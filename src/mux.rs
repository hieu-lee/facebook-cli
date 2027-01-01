//! Joins the separate picture and sound files of a DASH video into one plain MP4, without
//! re-encoding. Both are fragmented MP4 files with a single track. The result has ordinary sample
//! tables, so every player can open it and seek in it.
use crate::cdp::Res;
use std::ops::Range;

const MOVIE_TIMESCALE: u64 = 1000;
const MAX_SAMPLES: usize = 1 << 20;
const BAD: &str = "unsupported video structure";

struct Sample {
    offset: usize,
    size: u32,
    duration: u32,
    shift: i32,
    sync: bool,
}

/// Consecutive samples that are also consecutive bytes of the source.
struct Chunk {
    track: usize,
    start: f64,
    samples: u32,
    bytes: Range<usize>,
}

struct Track<'a> {
    header: Vec<u8>,
    edits: Vec<(u64, i64)>,
    media_header: Vec<u8>,
    handler: &'a [u8],
    information: Vec<u8>,
    description: &'a [u8],
    timescale: u32,
    /// sum of the sample durations
    duration: u64,
    /// when the last sample leaves the screen; later than `duration` for reordered pictures
    end: u64,
    samples: Vec<Sample>,
}

pub struct Joined {
    pub header: Vec<u8>,
    /// source index and byte range, in file order after the header
    pub body: Vec<(usize, Range<usize>)>,
}

fn bytes(data: &[u8], at: usize, len: usize) -> Res<&[u8]> {
    at.checked_add(len)
        .and_then(|end| data.get(at..end))
        .ok_or_else(|| BAD.into())
}

fn u32_at(data: &[u8], at: usize) -> Res<u32> {
    Ok(u32::from_be_bytes(
        bytes(data, at, 4)?.try_into().map_err(|_| BAD)?,
    ))
}

fn u64_at(data: &[u8], at: usize) -> Res<u64> {
    Ok(u64::from_be_bytes(
        bytes(data, at, 8)?.try_into().map_err(|_| BAD)?,
    ))
}

/// A field that is 8 bytes wide in version 1 of its box and 4 bytes in version 0.
fn sized(data: &[u8], v0: usize, v1: usize) -> Res<u64> {
    if bytes(data, 0, 1)?[0] == 1 {
        u64_at(data, v1)
    } else {
        Ok(u32_at(data, v0)?.into())
    }
}

fn set_sized(data: &mut [u8], v0: usize, v1: usize, value: u64) -> Res<()> {
    if bytes(data, 0, 1)?[0] == 1 {
        bytes(data, v1, 8)?;
        data[v1..v1 + 8].copy_from_slice(&value.to_be_bytes());
    } else {
        bytes(data, v0, 4)?;
        let value = u32::try_from(value).map_err(|_| BAD)?;
        data[v0..v0 + 4].copy_from_slice(&value.to_be_bytes());
    }
    Ok(())
}

struct Mp4Box<'a> {
    kind: [u8; 4],
    start: usize,
    whole: &'a [u8],
    body: &'a [u8],
}

fn boxes(data: &[u8]) -> Res<Vec<Mp4Box<'_>>> {
    let mut list = Vec::new();
    let mut start = 0;
    while start < data.len() {
        let (head, size) = match u32_at(data, start)? {
            0 => (8, data.len() - start),
            1 => (
                16,
                usize::try_from(u64_at(data, start + 8)?).map_err(|_| BAD)?,
            ),
            size => (8, size as usize),
        };
        let whole = bytes(data, start, size)?;
        list.push(Mp4Box {
            kind: bytes(data, start + 4, 4)?.try_into().map_err(|_| BAD)?,
            start,
            whole,
            body: whole.get(head..).ok_or(BAD)?,
        });
        start += size;
    }
    Ok(list)
}

/// The only box of this kind.
fn child<'a>(list: &[Mp4Box<'a>], kind: &[u8; 4]) -> Res<&'a [u8]> {
    let mut found = list.iter().filter(|b| b.kind == *kind);
    match (found.next(), found.next()) {
        (Some(b), None) => Ok(b.body),
        _ => Err(BAD.into()),
    }
}

fn track(data: &[u8]) -> Res<Track<'_>> {
    let top = boxes(data)?;
    let moov = boxes(child(&top, b"moov")?)?;
    let trak = boxes(child(&moov, b"trak")?)?;
    let mdia = boxes(child(&trak, b"mdia")?)?;
    let minf = boxes(child(&mdia, b"minf")?)?;
    let stbl = boxes(child(&minf, b"stbl")?)?;
    let description = child(&stbl, b"stsd")?;
    if matches!(bytes(description, 12, 4)?, b"encv" | b"enca") {
        return Err("protected video".into());
    }
    let extends = boxes(child(&moov, b"mvex")?)?;
    let trex = child(&extends, b"trex")?;
    let mut samples = Vec::new();
    let mut duration = 0u64;
    for moof in top.iter().filter(|b| b.kind == *b"moof") {
        let traf = boxes(child(&boxes(moof.body)?, b"traf")?)?;
        fragment(data, moof.start, &traf, trex, &mut samples, &mut duration)?;
    }
    if samples.is_empty() {
        return Err(BAD.into());
    }
    let mut time = 0;
    let end = samples.iter().map(|s| {
        time += u64::from(s.duration);
        time.saturating_add_signed(s.shift.into())
    });
    let end = end.max().unwrap_or(0);
    let media_header = child(&mdia, b"mdhd")?;
    let timescale = sized_timescale(media_header)?;
    let source_movie = sized_timescale(child(&moov, b"mvhd")?)?;
    let edits = match trak.iter().find(|b| b.kind == *b"edts") {
        Some(edts) => edit_list(child(&boxes(edts.body)?, b"elst")?, source_movie)?,
        None => Vec::new(),
    };
    Ok(Track {
        header: child(&trak, b"tkhd")?.to_vec(),
        edits,
        media_header: media_header.to_vec(),
        handler: child(&mdia, b"hdlr")?,
        information: minf
            .iter()
            .filter(|b| b.kind != *b"stbl")
            .flat_map(|b| b.whole)
            .copied()
            .collect(),
        description,
        timescale,
        duration,
        end,
        samples,
    })
}

/// `mvhd` and `mdhd` start with the same fields.
fn sized_timescale(header: &[u8]) -> Res<u32> {
    match u32_at(header, if bytes(header, 0, 1)?[0] == 1 { 20 } else { 12 })? {
        0 => Err(BAD.into()),
        timescale => Ok(timescale),
    }
}

/// Entries as (duration in the new movie timescale, start in the media).
fn edit_list(elst: &[u8], movie_timescale: u32) -> Res<Vec<(u64, i64)>> {
    let wide = bytes(elst, 0, 1)?[0] == 1;
    let entry = if wide { 20 } else { 12 };
    (0..u32_at(elst, 4)? as usize)
        .map(|i| {
            let row = bytes(elst, 8 + i * entry, entry)?;
            let (duration, start) = if wide {
                (u64_at(row, 0)?, u64_at(row, 8)? as i64)
            } else {
                (u32_at(row, 0)?.into(), i64::from(u32_at(row, 4)? as i32))
            };
            if u32_at(row, entry - 4)? != 0x10000 {
                return Err(BAD.into());
            }
            let duration =
                u128::from(duration) * u128::from(MOVIE_TIMESCALE) / u128::from(movie_timescale);
            Ok((u64::try_from(duration).map_err(|_| BAD)?, start))
        })
        .collect()
}

fn fragment(
    data: &[u8],
    moof: usize,
    traf: &[Mp4Box<'_>],
    trex: &[u8],
    samples: &mut Vec<Sample>,
    total: &mut u64,
) -> Res<()> {
    let tfhd = child(traf, b"tfhd")?;
    let flags = u32_at(tfhd, 0)?;
    let mut at = 8;
    let mut base = moof;
    if flags & 0x1 != 0 {
        base = usize::try_from(u64_at(tfhd, at)?).map_err(|_| BAD)?;
        at += 8;
    }
    if flags & 0x2 != 0 {
        at += 4;
    }
    let mut default = |flag, fallback| {
        if flags & flag == 0 {
            return u32_at(trex, fallback);
        }
        at += 4;
        u32_at(tfhd, at - 4)
    };
    let default_duration = default(0x8, 12)?;
    let default_size = default(0x10, 16)?;
    let default_flags = default(0x20, 20)?;
    let start = sized(child(traf, b"tfdt")?, 4, 4)?;
    if start != *total {
        // a gap holds the last picture longer; anything else cannot be told in sample tables
        let gap = start
            .checked_sub(*total)
            .and_then(|gap| u32::try_from(gap).ok())
            .ok_or(BAD)?;
        let last = samples.last_mut().ok_or(BAD)?;
        last.duration = last.duration.checked_add(gap).ok_or(BAD)?;
        *total = start;
    }
    let mut offset = base;
    for trun in traf.iter().filter(|b| b.kind == *b"trun").map(|b| b.body) {
        let flags = u32_at(trun, 0)?;
        let count = u32_at(trun, 4)? as usize;
        if samples.len() + count > MAX_SAMPLES {
            return Err(BAD.into());
        }
        let mut at = 8;
        let mut next = || {
            at += 4;
            u32_at(trun, at - 4)
        };
        if flags & 0x1 != 0 {
            offset = base
                .checked_add_signed(next()? as i32 as isize)
                .ok_or(BAD)?;
        }
        let mut first_flags = if flags & 0x4 != 0 {
            Some(next()?)
        } else {
            None
        };
        for _ in 0..count {
            let mut field = |flag, default| {
                if flags & flag == 0 {
                    Ok(default)
                } else {
                    next()
                }
            };
            let duration = field(0x100, default_duration)?;
            let size = field(0x200, default_size)?;
            let sample_flags = field(0x400, default_flags)?;
            let shift = field(0x800, 0)? as i32;
            bytes(data, offset, size as usize)?;
            samples.push(Sample {
                offset,
                size,
                duration,
                shift,
                sync: first_flags.take().unwrap_or(sample_flags) & 0x10000 == 0,
            });
            offset += size as usize;
            *total += u64::from(duration);
        }
    }
    Ok(())
}

/// About one second each, so that picture and sound of the same moment stay close in the file.
fn chunks(index: usize, track: &Track) -> Vec<Chunk> {
    let mut list: Vec<Chunk> = Vec::new();
    let (mut time, mut chunk_start) = (0u64, 0u64);
    for sample in &track.samples {
        let end = sample.offset + sample.size as usize;
        match list.last_mut() {
            Some(chunk)
                if chunk.bytes.end == sample.offset
                    && time - chunk_start < u64::from(track.timescale) =>
            {
                chunk.samples += 1;
                chunk.bytes.end = end;
            }
            _ => {
                chunk_start = time;
                list.push(Chunk {
                    track: index,
                    start: time as f64 / f64::from(track.timescale),
                    samples: 1,
                    bytes: sample.offset..end,
                });
            }
        }
        time += u64::from(sample.duration);
    }
    list
}

fn put(kind: &[u8; 4], parts: &[&[u8]]) -> Res<Vec<u8>> {
    let size = 8 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut out = Vec::with_capacity(size);
    out.extend(u32::try_from(size).map_err(|_| BAD)?.to_be_bytes());
    out.extend(kind);
    for part in parts {
        out.extend(*part);
    }
    Ok(out)
}

/// A box that is a version/flags word, an entry count and rows of numbers.
fn table<const N: usize>(kind: &[u8; 4], version: u8, rows: &[[u32; N]]) -> Res<Vec<u8>> {
    let mut body = vec![version, 0, 0, 0];
    body.extend((rows.len() as u32).to_be_bytes());
    body.extend(rows.iter().flatten().flat_map(|v| v.to_be_bytes()));
    put(kind, &[&body])
}

/// Run-length rows of (count, value).
fn runs(values: impl Iterator<Item = u32>) -> Vec<[u32; 2]> {
    let mut rows: Vec<[u32; 2]> = Vec::new();
    for value in values {
        match rows.last_mut() {
            Some(row) if row[1] == value => row[0] += 1,
            _ => rows.push([1, value]),
        }
    }
    rows
}

fn sample_tables(track: &Track, chunks: &[(&Chunk, u32)]) -> Res<Vec<u8>> {
    let samples = &track.samples;
    let mut parts = vec![
        put(b"stsd", &[track.description])?,
        table(b"stts", 0, &runs(samples.iter().map(|s| s.duration)))?,
    ];
    if samples.iter().any(|s| s.shift != 0) {
        let version = u8::from(samples.iter().any(|s| s.shift < 0));
        let shifts = runs(samples.iter().map(|s| s.shift as u32));
        parts.push(table(b"ctts", version, &shifts)?);
    }
    if samples.iter().any(|s| !s.sync) {
        let keys: Vec<_> = (1u32..)
            .zip(samples)
            .filter(|(_, s)| s.sync)
            .map(|(i, _)| [i])
            .collect();
        parts.push(table(b"stss", 0, &keys)?);
    }
    let mut per_chunk: Vec<[u32; 3]> = Vec::new();
    for (i, (chunk, _)) in (1u32..).zip(chunks) {
        if per_chunk.last().is_none_or(|row| row[1] != chunk.samples) {
            per_chunk.push([i, chunk.samples, 1]);
        }
    }
    parts.push(table(b"stsc", 0, &per_chunk)?);
    let mut sizes = vec![0; 8];
    sizes.extend((samples.len() as u32).to_be_bytes());
    sizes.extend(samples.iter().flat_map(|s| s.size.to_be_bytes()));
    parts.push(put(b"stsz", &[&sizes])?);
    let offsets: Vec<_> = chunks.iter().map(|(_, offset)| [*offset]).collect();
    parts.push(table(b"stco", 0, &offsets)?);
    put(b"stbl", &[&parts.concat()])
}

fn movie(tracks: &mut [Track], chunks: &[Chunk], body_start: u32) -> Res<Vec<u8>> {
    let mut placed: Vec<Vec<(&Chunk, u32)>> = tracks.iter().map(|_| Vec::new()).collect();
    let mut offset = body_start;
    for chunk in chunks {
        placed[chunk.track].push((chunk, offset));
        offset = u32::try_from(chunk.bytes.len())
            .ok()
            .and_then(|len| offset.checked_add(len))
            .ok_or(BAD)?;
    }
    let mut longest = 0;
    let mut parts = Vec::new();
    for (id, (track, chunks)) in (1u32..).zip(tracks.iter_mut().zip(&placed)) {
        let scale = |media: u64| media * MOVIE_TIMESCALE / u64::from(track.timescale);
        // fragmented files leave the length of the last edit open (0)
        if let Some((length @ 0, start)) = track.edits.last_mut() {
            *length = scale(track.end.saturating_sub((*start).max(0) as u64));
        }
        let length = if track.edits.is_empty() {
            scale(track.duration)
        } else {
            track.edits.iter().map(|(length, _)| length).sum()
        };
        longest = longest.max(length);
        set_sized(&mut track.header, 20, 28, length)?;
        let id_at = if track.header[0] == 1 { 20 } else { 12 };
        track.header[id_at..id_at + 4].copy_from_slice(&id.to_be_bytes());
        set_sized(&mut track.media_header, 16, 24, track.duration)?;
        let mut trak = put(b"tkhd", &[&track.header])?;
        if !track.edits.is_empty() {
            let mut elst = vec![1, 0, 0, 0];
            elst.extend((track.edits.len() as u32).to_be_bytes());
            for (length, start) in &track.edits {
                elst.extend(length.to_be_bytes());
                elst.extend(start.to_be_bytes());
                elst.extend(0x10000u32.to_be_bytes());
            }
            trak.extend(put(b"edts", &[&put(b"elst", &[&elst])?])?);
        }
        let tables = sample_tables(track, chunks)?;
        trak.extend(put(
            b"mdia",
            &[
                &put(b"mdhd", &[&track.media_header])?,
                &put(b"hdlr", &[track.handler])?,
                &put(b"minf", &[&track.information, &tables])?,
            ],
        )?);
        parts.extend(put(b"trak", &[&trak])?);
    }
    let mut header = [0u8; 100];
    let mut set = |at: usize, value: u32| header[at..at + 4].copy_from_slice(&value.to_be_bytes());
    set(12, MOVIE_TIMESCALE as u32);
    set(16, u32::try_from(longest).map_err(|_| BAD)?);
    set(20, 0x10000); // normal speed
    set(24, 0x0100_0000); // full volume
    set(36, 0x10000); // identity matrix
    set(52, 0x10000);
    set(68, 0x4000_0000);
    set(96, tracks.len() as u32 + 1); // next free track id
    put(b"moov", &[&put(b"mvhd", &[&header])?, &parts])
}

/// Each source holds one track. The output plays them together.
pub fn join(sources: &[Vec<u8>]) -> Res<Joined> {
    let mut tracks = sources
        .iter()
        .map(|data| track(data))
        .collect::<Res<Vec<_>>>()?;
    let mut order: Vec<_> = tracks
        .iter()
        .enumerate()
        .flat_map(|(i, track)| chunks(i, track))
        .collect();
    order.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut header = put(b"ftyp", &[b"isom\0\0\x02\0isomiso2mp41"])?;
    let size: usize = order.iter().map(|c| c.bytes.len()).sum();
    // offsets have a fixed width, so the first pass already has the final size
    let body_start = header.len() + movie(&mut tracks, &order, 0)?.len() + 8;
    header.extend(movie(&mut tracks, &order, body_start as u32)?);
    header.extend(u32::try_from(size + 8).map_err(|_| BAD)?.to_be_bytes());
    header.extend(b"mdat");
    Ok(Joined {
        header,
        body: order.into_iter().map(|c| (c.track, c.bytes)).collect(),
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    // Made with ffmpeg: 3 s of 32x32 H.264 at 5 fps with B-frames and a key frame every second,
    // and 3 s of AAC, each fragmented once a second like Facebook's files.
    pub const VIDEO: &[u8] = include_bytes!("../tests/dash-video.mp4");
    pub const AUDIO: &[u8] = include_bytes!("../tests/dash-audio.mp4");
    /// `join` of the two. After a change of the layout, write it again and check it: `ffmpeg -i F
    /// -f framemd5 -` must list the same frames and times as for the two sources.
    pub const JOINED: &[u8] = include_bytes!("../tests/dash-joined.mp4");

    #[test]
    fn picture_and_sound_become_one_file() {
        let sources = [VIDEO.to_vec(), AUDIO.to_vec()];
        let Joined { mut header, body } = join(&sources).unwrap();
        for (source, range) in body {
            header.extend(&sources[source][range]);
        }
        assert!(header == JOINED, "{} bytes", header.len());
    }

    /// The last fragment starts at 20480 of 30720 ticks, and every picture lasts 2048.
    #[test]
    fn a_gap_holds_the_picture_and_an_overlap_is_refused() {
        let at = VIDEO.windows(4).rposition(|w| w == b"tfdt").unwrap() + 12;
        let moved = |start: u32| {
            let mut data = VIDEO.to_vec();
            assert_eq!(data[at..at + 4], 20480u32.to_be_bytes());
            data[at..at + 4].copy_from_slice(&start.to_be_bytes());
            join(&[data])
        };
        let header = moved(20480 + 1024).unwrap().header;
        let field = |kind: &[u8], offset: usize| {
            let start = header.windows(4).position(|w| w == kind).unwrap() + 4 + offset;
            &header[start..]
        };
        assert!(field(b"mdhd", 16).starts_with(&31744u32.to_be_bytes()));
        let times = [3u32, 9, 2048, 1, 3072, 5, 2048].map(u32::to_be_bytes);
        assert!(field(b"stts", 4).starts_with(&times.concat()));
        assert!(moved(20480 - 1024).is_err());
    }

    /// Release builds abort on a panic, which would end the daemon.
    #[test]
    fn damaged_files_are_refused_without_a_panic() {
        for end in 0..VIDEO.len() {
            let _ = join(&[VIDEO[..end].to_vec()]);
        }
        let mut data = [VIDEO.to_vec()];
        for at in 0..VIDEO.len() {
            for value in [0, 1, 0x7f, 0xff] {
                data[0][at] = value;
                let _ = join(&data);
            }
            data[0][at] = VIDEO[at];
        }
        for bad in [
            &b""[..],
            b"<html>not a video</html>",
            &VIDEO[..VIDEO.len() / 2],
        ] {
            assert!(join(&[bad.to_vec()]).is_err());
        }
    }
}
