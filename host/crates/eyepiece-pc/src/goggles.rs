//! The goggles over tinkerglass' control link, kept open while eyepiece-pc runs: the tinkerglass
//! status, the running apps and every mod's settings, for the browser UI, which can change a
//! setting. The connection is the process's shared one ([`eyepiece_link::control::shared`]), so
//! the PC Display session's stream runs on it too.
//!
//! One thread: connect (again every two seconds while the mods do not answer), subscribe to
//! status and settings events, report a [`wire::Goggles`] whenever something changed, and carry
//! out the UI's setting changes.

use eyepiece_link::control::{self, pb, ControlLink};
use eyepiece_link::proto::wire;
use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

enum Cmd {
    Set { module: String, key: String, value: String },
}

/// The monitor: its last report and a way to change a setting.
#[derive(Clone)]
pub struct Monitor {
    tx: Sender<Cmd>,
    last: Arc<Mutex<wire::Goggles>>,
}

impl Monitor {
    /// Start the thread. `report` gets every new state (and the error of a failed change).
    pub fn spawn(serial: Option<String>, report: impl Fn(Result<wire::Goggles, String>) + Send + 'static) -> Monitor {
        let (tx, rx) = mpsc::channel();
        let last = Arc::new(Mutex::new(wire::Goggles { message: "looking for the goggles…".into(), ..Default::default() }));
        let shared = last.clone();
        thread::Builder::new()
            .name("goggles".into())
            .spawn(move || run(serial, rx, shared, report))
            .expect("goggles thread");
        Monitor { tx, last }
    }

    /// The last report.
    pub fn last(&self) -> wire::Goggles {
        self.last.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Change one setting; the new state follows as a report.
    pub fn set(&self, module: String, key: String, value: String) {
        let _ = self.tx.send(Cmd::Set { module, key, value });
    }
}

/// One setting as a mod's mod.json declares it (its `config`).
#[derive(Debug, Clone, PartialEq, Default)]
struct Field {
    r#type: String,
    label: String,
    /// as stored: bool "1"/"0", int in decimal, enum the option
    default: String,
    options: Vec<String>,
    min: i32,
    max: i32,
    step: i32,
    unit: String,
    live: bool,
    secret: bool,
}

/// What the goggles' UI needs of a mod's mod.json: its name and its settings.
#[derive(Debug, Clone, PartialEq, Default)]
struct ModSchema {
    name: String,
    fields: Vec<(String, Field)>,
}

/// A mod's mod.json as the goggles' `get_manifest` gives it.
fn parse_manifest(module: &str, json: &str) -> Result<ModSchema, String> {
    let m: serde_json::Value = serde_json::from_str(json).map_err(|e| format!("the mod.json of {module}: {e}"))?;
    let text = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
    let int = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_i64()).map_or(0, |x| x as i32);
    let fields = m
        .get("config")
        .and_then(|c| c.as_object())
        .map(|c| {
            c.iter()
                .map(|(key, f)| {
                    let default = match f.get("default") {
                        Some(serde_json::Value::Bool(b)) => if *b { "1" } else { "0" }.to_string(),
                        Some(serde_json::Value::Number(n)) => n.to_string(),
                        Some(serde_json::Value::String(s)) => s.clone(),
                        _ => String::new(),
                    };
                    let options = f
                        .get("options")
                        .and_then(|o| o.as_array())
                        .map(|o| o.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                        .unwrap_or_default();
                    let field = Field {
                        r#type: text(f, "type"),
                        label: text(f, "label"),
                        default,
                        options,
                        min: int(f, "min"),
                        max: int(f, "max"),
                        step: int(f, "step"),
                        unit: text(f, "unit"),
                        live: f.get("live").and_then(|x| x.as_bool()).unwrap_or(false),
                        secret: f.get("secret").and_then(|x| x.as_bool()).unwrap_or(false),
                    };
                    (key.clone(), field)
                })
                .collect()
        })
        .unwrap_or_default();
    let name = text(&m, "name");
    Ok(ModSchema { name: if name.is_empty() { module.into() } else { name }, fields })
}

/// A mod's settings for the UI, in the order the goggles keep them; secrets (passwords) are left out.
fn mod_settings(schema: &ModSchema, values: &[pb::Setting]) -> Vec<wire::GogglesSetting> {
    let stored: HashMap<&str, &str> = values.iter().map(|v| (v.key.as_str(), v.value.as_str())).collect();
    let mut keys: Vec<&str> = values.iter().map(|v| v.key.as_str()).collect();
    for (k, _) in &schema.fields {
        if !stored.contains_key(k.as_str()) {
            keys.push(k);
        }
    }
    keys.into_iter()
        .filter_map(|k| {
            let f = &schema.fields.iter().find(|(key, _)| key == k)?.1;
            (!f.secret).then(|| wire::GogglesSetting {
                key: k.into(),
                r#type: f.r#type.clone(),
                label: f.label.clone(),
                value: stored.get(k).map_or_else(|| f.default.clone(), |v| v.to_string()),
                options: f.options.clone(),
                min: f.min,
                max: f.max,
                step: f.step,
                unit: f.unit.clone(),
                live: f.live,
            })
        })
        .collect()
}

/// The session's mode as the UI names it.
fn session_mode(s: &pb::Status) -> (String, bool) {
    let info = s.tgd_status.as_ref().and_then(|t| t.session.as_ref()).and_then(|t| t.info.as_ref());
    let Some(info) = info else { return (String::new(), false) };
    let mode = match pb::SessionMode::try_from(info.mode) {
        Ok(pb::SessionMode::Boot) => "boot",
        Ok(pb::SessionMode::Start) => "start",
        _ => "",
    };
    (mode.into(), info.healthy)
}

/// The state as the link reports it now; the mods' mod.json is kept per connection (it changes
/// only with an install, which restarts the session and with it the link).
fn snapshot(link: &ControlLink, schemas: &mut HashMap<String, ModSchema>) -> Result<wire::Goggles, String> {
    let s = link.status()?;
    let (session, healthy) = session_mode(&s);
    let mut g = wire::Goggles {
        connected: true,
        version: s.version,
        session,
        healthy,
        apps: s.apps.into_iter().map(|a| wire::GogglesApp { entry: a.entry, label: a.label, running: a.pid != 0 }).collect(),
        ..Default::default()
    };
    for m in link.get_config("")? {
        if !schemas.contains_key(&m.r#mod) {
            let schema = parse_manifest(&m.r#mod, &link.get_manifest(&m.r#mod)?)?;
            schemas.insert(m.r#mod.clone(), schema);
        }
        let schema = &schemas[&m.r#mod];
        g.mods.push(wire::GogglesMod { r#mod: m.r#mod.clone(), name: schema.name.clone(), settings: mod_settings(schema, &m.values) });
    }
    Ok(g)
}

fn run(
    serial: Option<String>,
    rx: Receiver<Cmd>,
    last: Arc<Mutex<wire::Goggles>>,
    report: impl Fn(Result<wire::Goggles, String>),
) {
    let publish = |g: wire::Goggles| {
        let mut l = last.lock().unwrap_or_else(|e| e.into_inner());
        if *l != g {
            *l = g.clone();
            drop(l);
            report(Ok(g));
        }
    };
    let mut link: Option<Arc<ControlLink>> = None;
    let mut schemas = HashMap::new();
    // a session that ends may say nothing: the link just goes quiet. A status request after a
    // quiet while is the heartbeat (and keeps the report fresh).
    let mut heard = Instant::now();
    loop {
        // connect
        if link.is_none() {
            match control::shared(serial.as_deref()) {
                Ok(l) => {
                    schemas.clear();
                    let ok = l.subscribe(&[pb::Topic::Status, pb::Topic::Config]).and_then(|_| snapshot(&l, &mut schemas));
                    match ok {
                        Ok(g) => {
                            link = Some(l);
                            heard = Instant::now();
                            publish(g);
                        }
                        Err(e) => publish(wire::Goggles { message: e, ..Default::default() }),
                    }
                }
                Err(e) => publish(wire::Goggles { message: e, ..Default::default() }),
            }
            if link.is_none() {
                match rx.recv_timeout(Duration::from_secs(2)) {
                    Ok(Cmd::Set { .. }) => report(Err("the goggles are not connected over the control link".into())),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                continue;
            }
        }
        let Some(l) = link.clone() else { continue };
        // the UI's changes, then the goggles' events
        let mut changed = false;
        let mut failed: Option<String> = None;
        loop {
            match rx.try_recv() {
                Ok(Cmd::Set { module, key, value }) => match l.set_config(&module, &[(key.clone(), value)], true) {
                    Ok(_) => changed = true,
                    Err(e) => report(Err(format!("the goggles did not take {module} {key}: {e}"))),
                },
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => return,
            }
        }
        match l.poll_event(Duration::from_millis(200)) {
            Ok(Some(_)) => changed = true,
            Ok(None) => {}
            Err(e) => failed = Some(e),
        }
        changed |= heard.elapsed() > Duration::from_secs(5);
        if failed.is_none() && changed {
            heard = Instant::now();
            match snapshot(&l, &mut schemas) {
                Ok(g) => publish(g),
                Err(e) => failed = Some(e),
            }
        }
        if let Some(e) = failed {
            // the session ended (or the goggles went away): look again
            link = None;
            publish(wire::Goggles {
                message: format!("the control link ended ({e}); the tinkerglass mods are not running"),
                ..Default::default()
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOUNDS: &str = r#"{"id":"sounds","name":"Sounds","config":{
        "sound":{"type":"enum","label":"Melody","default":"Wood","options":["Original","Wood"],"live":true},
        "volume":{"type":"int","label":"Buzzer volume","default":50,"min":10,"max":200,"step":10,"unit":"%","live":true},
        "all":{"type":"bool","label":"Apply to all sounds","default":true},
        "psk":{"type":"string","label":"Password","default":"","secret":true}}}"#;

    #[test]
    fn settings_come_from_the_installed_mod_json() {
        let schema = parse_manifest("sounds", SOUNDS).unwrap();
        assert_eq!(schema.name, "Sounds");
        let set = |k: &str, v: &str| pb::Setting { key: k.into(), value: v.into() };
        // the goggles' order and values; a setting they did not send gets its default
        let got = mod_settings(&schema, &[set("volume", "120"), set("sound", "Original"), set("psk", "x")]);
        let keys: Vec<&str> = got.iter().map(|s| s.key.as_str()).collect();
        assert_eq!(keys, ["volume", "sound", "all"], "the secret stays out");
        assert_eq!((got[0].value.as_str(), got[0].min, got[0].max, got[0].step, got[0].unit.as_str()), ("120", 10, 200, 10, "%"));
        assert_eq!(got[1].options, ["Original", "Wood"]);
        assert!(got[1].live && !got[2].live);
        assert_eq!((got[2].r#type.as_str(), got[2].value.as_str()), ("bool", "1"));
        assert!(parse_manifest("x", "not json").is_err());
        assert_eq!(parse_manifest("x", "{}").unwrap(), ModSchema { name: "x".into(), fields: vec![] });
    }

    #[test]
    fn the_session_mode_and_health_come_from_tgd_status() {
        let mut s = pb::Status::default();
        assert_eq!(session_mode(&s), (String::new(), false));
        s.tgd_status = Some(pb::TgdStatus {
            session: Some(pb::TgdSession {
                running: true,
                info: Some(pb::SessionInfo { mode: pb::SessionMode::Boot as i32, healthy: true, ..Default::default() }),
                health: None,
            }),
            ..Default::default()
        });
        assert_eq!(session_mode(&s), ("boot".into(), true));
    }
}
