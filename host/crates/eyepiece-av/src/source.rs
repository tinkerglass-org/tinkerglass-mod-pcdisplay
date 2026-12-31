//! Frame sources as AVFrames: screen capture backends (wrapped without copies), the
//! lavfi test pattern and looping media files.

use crate::ffi::*;
use crate::hw::wrap_cpu;
#[cfg(target_os = "linux")]
use crate::hw::DrmFrames;
use std::ptr;
use eyepiece_capture::pacer::Pacer;
use eyepiece_capture::{Capture, FrameData};
use eyepiece_link::clock::{mono_us, sleep_until_us};

pub struct SourceFrame {
    pub frame: Frame,
    /// when the content was current on the PC (vblank / present / generated)
    pub t_us: u64,
    /// when we had it in hand
    pub t_ready_us: u64,
}

pub trait Source: Send {
    /// Next frame when due (see `Capture::next_frame`); None = nothing new for ~100 ms.
    fn next(&mut self, force: bool) -> Result<Option<SourceFrame>, String>;
    fn describe(&self) -> String;
    fn refresh_hz(&self) -> Option<f64>;
}

/// A screen capture backend → AVFrames (DMA-BUF → DRM_PRIME, CPU → wrapped buffer).
pub struct CaptureSource {
    cap: Box<dyn Capture>,
    #[cfg(target_os = "linux")]
    drm: Option<DrmFrames>,
    #[cfg(target_os = "macos")]
    videotoolbox: Option<crate::hw::VideoToolboxFrames>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    drm_device: String,
}
impl CaptureSource {
    /// `drm_device`: DRM node used to wrap DMA-BUFs (the GPU that owns them).
    pub fn new(cap: Box<dyn Capture>, drm_device: &str) -> CaptureSource {
        CaptureSource {
            cap,
            #[cfg(target_os = "linux")]
            drm: None,
            #[cfg(target_os = "macos")]
            videotoolbox: None,
            drm_device: drm_device.into(),
        }
    }
}
impl Source for CaptureSource {
    fn next(&mut self, force: bool) -> Result<Option<SourceFrame>, String> {
        let Some(f) = self.cap.next_frame(force)? else { return Ok(None) };
        let frame = match f.data {
            #[cfg(target_os = "linux")]
            FrameData::DmaBuf(d) => {
                if self.drm.is_none() {
                    self.drm = Some(DrmFrames::new(&self.drm_device)?);
                }
                self.drm.as_mut().unwrap().wrap(d)?
            }
            #[cfg(target_os = "macos")]
            FrameData::PixelBuffer(pixels) => {
                if self.videotoolbox.is_none() {
                    self.videotoolbox = Some(crate::hw::VideoToolboxFrames::new()?);
                }
                self.videotoolbox.as_mut().unwrap().wrap(pixels)?
            }
            FrameData::Cpu(c) => wrap_cpu(c)?,
        };
        Ok(Some(SourceFrame { frame, t_us: f.t_us, t_ready_us: f.t_ready_us }))
    }
    fn describe(&self) -> String {
        self.cap.describe()
    }
    fn refresh_hz(&self) -> Option<f64> {
        self.cap.refresh_hz()
    }
}

/// A source-only filter graph pulled frame by frame (lavfi test pattern).
struct PullGraph {
    graph: *mut AVFilterGraph,
    sink: *mut AVFilterContext,
}
impl Drop for PullGraph {
    fn drop(&mut self) {
        unsafe { avfilter_graph_free(&mut self.graph) };
    }
}
impl PullGraph {
    fn new(desc: &str) -> Result<PullGraph, String> {
        unsafe {
            let graph = avfilter_graph_alloc();
            let mut g = PullGraph { graph, sink: ptr::null_mut() };
            check(
                avfilter_graph_create_filter(
                    &mut g.sink,
                    avfilter_get_by_name(cstr("buffersink").as_ptr()),
                    cstr("out").as_ptr(),
                    ptr::null(),
                    ptr::null_mut(),
                    graph,
                ),
                "buffersink",
            )?;
            let mut inputs = avfilter_inout_alloc();
            (*inputs).name = av_strdup(cstr("out").as_ptr());
            (*inputs).filter_ctx = g.sink;
            let mut outputs: *mut AVFilterInOut = ptr::null_mut();
            let r = avfilter_graph_parse_ptr(graph, cstr(desc).as_ptr(), &mut inputs, &mut outputs, ptr::null_mut());
            avfilter_inout_free(&mut inputs);
            avfilter_inout_free(&mut outputs);
            check(r, &format!("lavfi '{desc}'"))?;
            check(avfilter_graph_config(graph, ptr::null_mut()), "lavfi config")?;
            Ok(g)
        }
    }
    fn pull(&mut self) -> Result<Frame, String> {
        let f = Frame::alloc();
        check(unsafe { av_buffersink_get_frame(self.sink, f.0) }, "lavfi pull")?;
        Ok(f)
    }
}
unsafe impl Send for PullGraph {}

/// testsrc2 (moving pattern + frame counter), generated when due.
pub struct TestSource {
    g: PullGraph,
    pacer: Pacer,
    desc: String,
}
impl TestSource {
    pub fn new(w: u32, h: u32, fps: u32, lavfi: Option<&str>) -> Result<TestSource, String> {
        let desc = lavfi.map(|s| s.to_string()).unwrap_or_else(|| format!("testsrc2=size={w}x{h}:rate={fps}"));
        Ok(TestSource { g: PullGraph::new(&desc)?, pacer: Pacer::new(fps as f64, None), desc })
    }
}
impl Source for TestSource {
    fn next(&mut self, _force: bool) -> Result<Option<SourceFrame>, String> {
        sleep_until_us(self.pacer.next_due());
        self.pacer.taken(mono_us());
        let frame = self.g.pull()?;
        // 'captured' = generated (pattern rendering time is not pipeline latency)
        let t = mono_us();
        Ok(Some(SourceFrame { frame, t_us: t, t_ready_us: t }))
    }
    fn describe(&self) -> String {
        format!("lavfi {}", self.desc)
    }
    fn refresh_hz(&self) -> Option<f64> {
        None
    }
}

const FILE_POLL_US: u64 = 100_000;

// The encoder rate caps how many frames we send. Only the file's presentation
// timestamps (or frame durations when timestamps are missing) set playback speed.
struct FileClock {
    limit: Pacer,
    nominal_us: u64,
    duration_us: u64,
    pts_us: Option<i64>,
    due_us: Option<u64>,
}

impl FileClock {
    fn new(fps: u32, rate: AVRational) -> Self {
        let hz = if rate.num > 0 && rate.den > 0 { rate.num as f64 / rate.den as f64 } else { fps.max(1) as f64 };
        let nominal_us = (1e6 / hz).round().max(1.0) as u64;
        Self {
            limit: Pacer::new(fps as f64, Some(hz)),
            nominal_us,
            duration_us: nominal_us,
            pts_us: None,
            due_us: None,
        }
    }

    fn schedule(&mut self, now: u64, pts_us: Option<i64>, duration_us: Option<i64>) -> Option<u64> {
        let step = pts_us.zip(self.pts_us)
            .and_then(|(pts, prev)| pts.checked_sub(prev)).filter(|&us| us > 0)
            .map_or(self.duration_us, |us| us as u64);
        self.pts_us = pts_us;
        self.duration_us = duration_us.filter(|&us| us > 0).map_or(self.nominal_us, |us| us as u64);
        let due = self.due_us.map_or(now, |prev| prev.saturating_add(step));
        // After a stall, resume here instead of sending a burst of stale frames.
        let due = if now.saturating_sub(due) > FILE_POLL_US { now } else { due };
        self.due_us = Some(due);
        if !self.limit.due(due) {
            return None;
        }
        self.limit.taken(due);
        Some(due)
    }
}

fn to_us(timestamp: i64, base: AVRational) -> Option<i64> {
    if timestamp == i64::MIN || base.num <= 0 || base.den <= 0 {
        return None;
    }
    let us = unsafe { av_rescale_q(timestamp, base, AVRational { num: 1, den: 1_000_000 }) };
    (us != i64::MIN).then_some(us)
}

/// A media file, decoded and looped forever.
pub struct FileSource {
    fmt: *mut AVFormatContext,
    dec: *mut AVCodecContext,
    stream: i32,
    pkt: *mut AVPacket,
    clock: FileClock,
    pending: Option<(Frame, u64)>,
    have_frame: bool,
    path: String,
}
unsafe impl Send for FileSource {}
impl Drop for FileSource {
    fn drop(&mut self) {
        unsafe {
            av_packet_free(&mut self.pkt);
            avcodec_free_context(&mut self.dec);
            avformat_close_input(&mut self.fmt);
        }
    }
}
impl FileSource {
    pub fn new(path: &str, fps: u32) -> Result<FileSource, String> {
        unsafe {
            let mut fmt: *mut AVFormatContext = ptr::null_mut();
            check(avformat_open_input(&mut fmt, cstr(path).as_ptr(), ptr::null(), ptr::null_mut()), &format!("open {path}"))?;
            check(avformat_find_stream_info(fmt, ptr::null_mut()), "find_stream_info")?;
            let mut codec: *const AVCodec = ptr::null();
            let stream = check(
                av_find_best_stream(fmt, AVMediaType::AVMEDIA_TYPE_VIDEO, -1, -1, &mut codec, 0),
                "no video stream",
            )?;
            let dec = avcodec_alloc_context3(codec);
            let st = *(*fmt).streams.add(stream as usize);
            check(avcodec_parameters_to_context(dec, (*st).codecpar), "decoder parameters")?;
            (*dec).pkt_timebase = (*st).time_base;
            (*dec).thread_count = 0;
            check(avcodec_open2(dec, codec, ptr::null_mut()), "open decoder")?;
            let rate = av_guess_frame_rate(fmt, st, ptr::null_mut());
            Ok(FileSource {
                fmt, dec, stream, pkt: av_packet_alloc(), clock: FileClock::new(fps, rate),
                pending: None, have_frame: false, path: path.into(),
            })
        }
    }
    fn decode_one(&mut self) -> Result<Frame, String> {
        unsafe {
            let f = Frame::alloc();
            loop {
                let r = avcodec_receive_frame(self.dec, f.0);
                if r >= 0 {
                    self.have_frame = true;
                    return Ok(f);
                }
                if r != EAGAIN_ && r != AVERROR_EOF_ {
                    check(r, "decode")?;
                }
                if r == AVERROR_EOF_ {
                    if !self.have_frame {
                        return Err("no decodable video frames".into());
                    }
                    let start = (**(*self.fmt).streams.add(self.stream as usize)).start_time;
                    let start = if start == i64::MIN { 0 } else { start };
                    check(av_seek_frame(self.fmt, self.stream, start, AVSEEK_FLAG_BACKWARD as i32), "loop video")?;
                    avcodec_flush_buffers(self.dec);
                    self.have_frame = false;
                    self.clock.pts_us = None;
                    continue;
                }
                let r = av_read_frame(self.fmt, self.pkt);
                if r == AVERROR_EOF_ {
                    // A threaded decoder can still hold the entire tail of a short clip.
                    check(avcodec_send_packet(self.dec, ptr::null()), "drain decoder")?;
                    continue;
                }
                check(r, "read")?;
                if (*self.pkt).stream_index == self.stream {
                    let r = avcodec_send_packet(self.dec, self.pkt);
                    av_packet_unref(self.pkt);
                    if r < 0 && r != EAGAIN_ {
                        check(r, "send_packet")?;
                    }
                } else {
                    av_packet_unref(self.pkt);
                }
            }
        }
    }
}
impl Source for FileSource {
    fn next(&mut self, _force: bool) -> Result<Option<SourceFrame>, String> {
        let deadline = mono_us() + FILE_POLL_US;
        let (frame, due) = loop {
            if let Some(pending) = self.pending.take() {
                break pending;
            }
            let frame = self.decode_one()?;
            let (pts, duration) = unsafe {
                let base = (*self.dec).pkt_timebase;
                (to_us((*frame.0).best_effort_timestamp, base), to_us((*frame.0).duration, base))
            };
            if let Some(due) = self.clock.schedule(mono_us(), pts, duration) {
                break (frame, due);
            }
            if mono_us() >= deadline {
                return Ok(None);
            }
        };
        // Keep stop and source changes responsive across a long still frame.
        sleep_until_us(due.min(deadline));
        if due > deadline {
            self.pending = Some((frame, due));
            return Ok(None);
        }
        let t = mono_us();
        Ok(Some(SourceFrame { frame, t_us: t, t_ready_us: t }))
    }
    fn describe(&self) -> String {
        format!("file {}", self.path)
    }
    fn refresh_hz(&self) -> Option<f64> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_speed_follows_presentation_times_even_with_a_faster_encoder() {
        let mut clock = FileClock::new(100, AVRational { num: 24, den: 1 });
        let base = AVRational { num: 1, den: 90_000 };
        let start = 2_000_000;
        for i in [0, 1, 2, 8, 24] {
            let pts = to_us(45_000 + i * 3750, base);
            assert_eq!(clock.schedule(start, pts, None), Some(start + (i as u64 * 1_000_000 + 12) / 24));
        }
    }

    #[test]
    fn slower_encoder_skips_frames_without_stretching_the_clip() {
        let mut clock = FileClock::new(30, AVRational { num: 60, den: 1 });
        let due: Vec<_> = (0..=60)
            .filter_map(|i| clock.schedule(2_000_000, Some(i * 1_000_000 / 60), None))
            .collect();
        assert_eq!(due.len(), 31);
        assert_eq!(due[0], 2_000_000);
        assert_eq!(due[30], 3_000_000);
    }

    #[test]
    fn missing_or_nonadvancing_timestamps_use_previous_duration_then_file_rate() {
        let mut clock = FileClock::new(60, AVRational { num: 25, den: 1 });
        let missing = to_us(i64::MIN, AVRational { num: 1, den: 1000 });
        assert_eq!(clock.schedule(2_000_000, Some(-200), Some(80_000)), Some(2_000_000));
        assert_eq!(clock.schedule(2_000_000, missing, None), Some(2_080_000));
        assert_eq!(clock.schedule(2_000_000, Some(300), None), Some(2_120_000));
        assert_eq!(clock.schedule(2_000_000, Some(300), None), Some(2_160_000));
        assert_eq!(clock.schedule(2_000_000, Some(0), None), Some(2_200_000));
        assert_eq!(clock.schedule(4_000_000, Some(40_000), None), Some(4_000_000));
    }

    #[test]
    #[ignore = "requires the ffmpeg command to generate a clip with B frames"]
    fn drains_delayed_frames_before_looping() {
        let path = std::env::temp_dir().join(format!("pcdisplay-loop-{}.mov", std::process::id()));
        let status = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-n", "-f", "lavfi", "-i", "testsrc2=size=128x72:rate=24:duration=1",
                "-c:v", "mpeg4", "-bf", "2", "-video_track_timescale", "24000"])
            .arg(&path).status().unwrap();
        assert!(status.success());
        let mut source = FileSource::new(path.to_str().unwrap(), 60).unwrap();
        let pts: Vec<_> = (0..48).map(|_| {
            let frame = source.decode_one().unwrap();
            unsafe { (*frame.0).best_effort_timestamp }
        }).collect();
        drop(source);
        std::fs::remove_file(path).unwrap();
        assert_eq!(pts, (0..48).map(|n| n % 24 * 1000).collect::<Vec<_>>());
    }
}
