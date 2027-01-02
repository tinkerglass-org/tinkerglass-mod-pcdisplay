//! Annex-B helpers: the bridge wants start-code delimited access units with SPS/PPS
//! (VPS/SPS/PPS) in front of every keyframe.

pub const START: [u8; 4] = [0, 0, 0, 1];

pub fn is_annexb(d: &[u8]) -> bool {
    d.starts_with(&[0, 0, 1]) || d.starts_with(&START)
}

/// NAL unit types in an Annex-B buffer.
pub fn nal_types(d: &[u8], hevc: bool) -> Vec<u8> {
    let mut v = vec![];
    let mut i = 0;
    while i + 3 <= d.len() {
        if d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 {
            if i + 3 < d.len() {
                let b = d[i + 3];
                v.push(if hevc { (b >> 1) & 0x3f } else { b & 0x1f });
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    v
}

/// Append an Annex-B access unit without its filler NAL units: a constant-bitrate encoder pads a still
/// picture up to the full rate, and a decoder ignores that.
pub fn push_without_filler(d: &[u8], hevc: bool, out: &mut Vec<u8>) {
    let filler = if hevc { 38 } else { 12 };
    let mut keep_from = Some(0);
    let mut i = 0;
    while i + 3 < d.len() {
        if d[i + 2] > 1 {
            i += 3;
            continue;
        }
        if d[i] != 0 || d[i + 1] != 0 || d[i + 2] != 1 {
            i += 1;
            continue;
        }
        let kind = if hevc { d[i + 3] >> 1 & 0x3f } else { d[i + 3] & 0x1f };
        // the zero byte of a long start code belongs to the unit it starts
        let start = if i > 0 && d[i - 1] == 0 { i - 1 } else { i };
        match (kind == filler, keep_from) {
            (true, Some(from)) => {
                out.extend_from_slice(&d[from..start]);
                keep_from = None;
            }
            (false, None) => keep_from = Some(start),
            _ => {}
        }
        i += 3;
    }
    if let Some(from) = keep_from {
        out.extend_from_slice(&d[from..]);
    }
}

pub fn has_param_sets(d: &[u8], hevc: bool) -> bool {
    let t = nal_types(d, hevc);
    if hevc {
        t.contains(&33) // SPS
    } else {
        t.contains(&7)
    }
}

/// Length-prefixed NAL units → Annex-B.
pub fn lp_to_annexb(d: &[u8], len_size: usize, out: &mut Vec<u8>) {
    let mut p = 0;
    while p + len_size <= d.len() {
        let mut n = 0usize;
        for k in 0..len_size {
            n = n << 8 | d[p + k] as usize;
        }
        p += len_size;
        let e = (p + n).min(d.len());
        out.extend_from_slice(&START);
        out.extend_from_slice(&d[p..e]);
        p = e;
    }
}

/// Encoder extradata (Annex-B already, or avcC / hvcC) → Annex-B parameter sets.
pub fn param_sets_from_extradata(ed: &[u8], hevc: bool) -> Vec<u8> {
    if is_annexb(ed) {
        return ed.to_vec();
    }
    let mut out = vec![];
    let rd16 = |p: usize| -> usize { if p + 2 <= ed.len() { (ed[p] as usize) << 8 | ed[p + 1] as usize } else { 0 } };
    if !hevc && ed.len() > 6 && ed[0] == 1 {
        // avcC
        let mut p = 5;
        for pass in 0..2 {
            if p >= ed.len() {
                break;
            }
            let n = if pass == 0 { (ed[p] & 0x1f) as usize } else { ed[p] as usize };
            p += 1;
            for _ in 0..n {
                let l = rd16(p);
                p += 2;
                if p + l > ed.len() {
                    return out;
                }
                out.extend_from_slice(&START);
                out.extend_from_slice(&ed[p..p + l]);
                p += l;
            }
        }
    } else if hevc && ed.len() > 23 {
        // hvcC
        let arrays = ed[22] as usize;
        let mut p = 23;
        for _ in 0..arrays {
            let n = rd16(p + 1);
            p += 3;
            for _ in 0..n {
                let l = rd16(p);
                p += 2;
                if p + l > ed.len() {
                    return out;
                }
                out.extend_from_slice(&START);
                out.extend_from_slice(&ed[p..p + l]);
                p += l;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn types() {
        let d = [0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 9];
        assert_eq!(nal_types(&d, false), vec![7, 8, 5]);
        assert!(has_param_sets(&d, false));
    }
    #[test]
    fn filler_goes_and_everything_else_stays() {
        let strip = |d: &[u8], hevc| {
            let mut out = vec![9];
            push_without_filler(d, hevc, &mut out);
            out.split_off(1)
        };
        let slice = [0, 0, 0, 1, 0x65, 9, 0, 0, 3, 1, 0, 0, 1, 0x41, 7, 1];
        let filler = [0, 0, 0, 1, 0x0c, 0xff, 0xff, 0xff, 0x80];
        assert_eq!(strip(&slice, false), slice);
        assert_eq!(strip(&[&slice[..], &filler].concat(), false), slice);
        assert_eq!(strip(&[&filler[..], &slice, &filler, &filler, &slice].concat(), false), [slice, slice].concat());
        assert_eq!(strip(&[&slice[..], &filler[1..], &slice].concat(), false), [slice, slice].concat());
        assert_eq!(strip(&filler, false), []);
        let hevc_filler = [0, 0, 0, 1, 38 << 1, 1, 0xff, 0x80];
        assert_eq!(strip(&[&slice[..], &hevc_filler].concat(), true), slice);
        assert_eq!(strip(&[&slice[..], &hevc_filler[1..], &slice].concat(), true), [slice, slice].concat());
        assert_eq!(strip(&[], false), []);
    }
    #[test]
    fn avcc() {
        let ed = [1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 2, 0x67, 0xaa, 1, 0, 1, 0x68];
        assert_eq!(param_sets_from_extradata(&ed, false), vec![0, 0, 0, 1, 0x67, 0xaa, 0, 0, 0, 1, 0x68]);
    }
}
