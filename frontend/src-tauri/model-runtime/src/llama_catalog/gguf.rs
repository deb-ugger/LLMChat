//! Read the GGUF v2/v3 directory only. Never render a template or allocate a
//! buffer based on a tensor size. Format: https://github.com/ggml-org/ggml/blob/master/docs/gguf.md
use std::io::{BufRead, BufReader, Read};

const LIMIT: u64 = 32 * 1024 * 1024;
enum Issue {
    Broken(&'static str),
    Unsupported(&'static str),
}
use Issue::{Broken, Unsupported};
type Check<T> = Result<T, Issue>;

struct Directory<R> {
    input: BufReader<R>,
    size: u64,
    pos: u64,
}

impl<R: Read> Directory<R> {
    fn reserve(&mut self, count: u64) -> Check<()> {
        if count > self.size - self.pos { return Err(Broken("文件头、元数据或张量目录被截断")); }
        if count > LIMIT - self.pos { return Err(Unsupported("目录超过 32 MiB，未完成检查")); }
        self.pos += count;
        Ok(())
    }

    fn bytes<const N: usize>(&mut self) -> Check<[u8; N]> {
        self.reserve(N as u64)?;
        let mut buf = [0; N];
        self.input.read_exact(&mut buf).map_err(|_| Broken("无法读取 GGUF 目录"))?;
        Ok(buf)
    }

    fn u32(&mut self) -> Check<u32> { Ok(u32::from_le_bytes(self.bytes()?)) }
    fn u64(&mut self) -> Check<u64> { Ok(u64::from_le_bytes(self.bytes()?)) }

    fn skip(&mut self, count: u64) -> Check<()> {
        self.reserve(count)?;
        let mut left = count as usize;
        while left > 0 {
            let n = left.min(self.input.fill_buf().map_err(|_| Broken("无法读取 GGUF 目录"))?.len());
            if n == 0 { return Err(Broken("GGUF 目录被截断")); }
            self.input.consume(n);
            left -= n;
        }
        Ok(())
    }

    fn string(&mut self, max: u64) -> Check<String> {
        let len = self.u64()?;
        self.reserve(len)?;
        if len > max { return Err(Unsupported("元数据键或聊天模板过长，未完成检查")); }
        let mut data = vec![0; len as usize];
        self.input.read_exact(&mut data).map_err(|_| Broken("无法读取 GGUF 字符串"))?;
        String::from_utf8(data).map_err(|_| Unsupported("元数据键或聊天模板不是有效的 UTF-8"))
    }

    fn skip_value(&mut self, kind: u32) -> Check<()> {
        let (kind, n) = if kind == 9 { (self.u32()?, self.u64()?) } else { (kind, 1) };
        let width = match kind {
            0 | 1 | 7 => 1, 2 | 3 => 2, 4..=6 => 4, 10..=12 => 8,
            8 => {
                if n > (self.size - self.pos) / 8 { return Err(Broken("字符串数组长度超出文件范围")); }
                if n > 1_048_576 { return Err(Unsupported("字符串数组过大，未完成检查")); }
                for _ in 0..n {
                    let len = self.u64()?;
                    self.skip(len)?;
                }
                return Ok(());
            }
            _ => return Err(Unsupported("未识别的元数据类型，未完成检查")),
        };
        self.skip(n.checked_mul(width).ok_or(Broken("元数据数组长度溢出"))?)
    }

    fn inspect(&mut self, notes: &mut Vec<String>) -> Check<()> {
        if &self.bytes::<4>()? != b"GGUF" { return Err(Broken("不是 GGUF 权重")); }
        if !matches!(self.u32()?, 2 | 3) { return Err(Unsupported("未识别的 GGUF 版本或字节序，未完成检查")); }
        let tensors = self.u64()?;
        let metadata = self.u64()?;
        if metadata > self.size / 12 || tensors > self.size / 24 { return Err(Broken("声明的目录项数超出文件范围")); }
        if metadata > 65_536 || tensors > 200_000 { return Err(Unsupported("目录项过多，未完成检查")); }
        let mut alignment = 32_u64;
        let mut flagged_template = false;
        let mut keys = std::collections::HashSet::new();
        let mut duplicate_key = false;
        for _ in 0..metadata {
            let key = self.string(1024)?;
            if !duplicate_key && !keys.insert(key.clone()) {
                duplicate_key = true;
                notes.push("存在重复元数据键，请核对模型来源".into());
            }
            let kind = self.u32()?;
            if key == "general.alignment" {
                if kind != 4 { return Err(Unsupported("无法识别张量对齐设置")); }
                alignment = self.u32()? as u64;
                if alignment == 0 || alignment % 8 != 0 { return Err(Unsupported("张量对齐设置异常，未核对文件末尾")); }
            } else if kind == 8 && (key == "tokenizer.chat_template" || key.starts_with("tokenizer.chat_template.")) {
                let text = self.string(1024 * 1024)?.to_ascii_lowercase();
                if !flagged_template && ["ignore all previous instructions", "ignore previous instructions",
                    "disregard previous instructions", "忽略之前的所有指令", "忽略以上指令", "忽略之前的指令"]
                    .iter().any(|phrase| text.contains(*phrase)) {
                    flagged_template = true;
                    notes.push("聊天模板包含要求忽略先前指令的文本，请核对模板来源".into());
                }
            } else {
                self.skip_value(kind)?;
            }
        }

        let mut end = 0;
        let mut known_sizes = true;
        for _ in 0..tensors {
            let name = self.u64()?;
            self.skip(name)?;
            let dims = self.u32()?;
            if !(1..=4).contains(&dims) { return Err(Unsupported("张量维数异常，未核对文件末尾")); }
            let mut elements = 1_u64;
            for _ in 0..dims {
                elements = elements.checked_mul(self.u64()?).ok_or(Broken("张量维度乘积溢出"))?;
            }
            let kind = self.u32()?;
            let offset = self.u64()?;
            // Offsets start at the aligned end of the complete directory, including
            // entries we have not read yet. This bound also applies to unknown formats.
            end = end.max(offset);
            let Some((block, bytes)) = quant_size(kind) else { known_sizes = false; continue; };
            if elements % block != 0 { known_sizes = false; continue; }
            let len = (elements / block).checked_mul(bytes).ok_or(Broken("张量长度溢出"))?;
            end = end.max(offset.checked_add(len).ok_or(Broken("张量偏移溢出"))?);
        }
        if tensors == 0 { return Err(Unsupported("文件没有张量，请核对用途")); }
        let aligned = |n: u64| n.div_ceil(alignment).saturating_mul(alignment);
        let available = self.size.checked_sub(aligned(self.pos)).ok_or(Broken("张量数据被截断"))?;
        if end > available { return Err(Broken("张量数据被截断")); }
        if !known_sizes { return Err(Unsupported("含未知量化类型或非标准块尺寸，未核对文件末尾")); }
        let extra = available.saturating_sub(aligned(end));
        if extra > 0 { notes.push(format!("最后一个张量对齐后还有 {extra} 字节，请核对文件来源")); }
        Ok(())
    }
}

// (elements, bytes) per block, from gguf-py/gguf/constants.py GGML_QUANT_SIZES.
// Only compute an end position for recognized formats.
fn quant_size(kind: u32) -> Option<(u64, u64)> {
    Some(match kind {
        0 | 26 => (1, 4), 1 | 25 | 30 => (1, 2), 24 | 43 => (1, 1), 27 | 28 => (1, 8),
        2 | 20 => (32, 18), 3 => (32, 20), 6 => (32, 22), 7 => (32, 24), 8 => (32, 34),
        10 => (256, 84), 11 | 21 => (256, 110), 12 => (256, 144), 13 => (256, 176),
        14 => (256, 210), 15 => (256, 292), 16 | 35 => (256, 66), 17 => (256, 74),
        18 => (256, 98), 19 => (256, 50), 22 => (256, 82), 23 => (256, 136),
        29 => (256, 56), 34 => (256, 54), 39 => (32, 17), 40 => (64, 36), 41 => (128, 18),
        42 => (64, 18),
        _ => return None,
    })
}

pub(super) fn inspect(input: impl Read, size: u64) -> Result<Vec<String>, String> {
    let mut notes = Vec::new();
    let mut reader = Directory { input: BufReader::new(input.take(LIMIT)), size, pos: 0 };
    match reader.inspect(&mut notes) {
        Ok(()) => {}
        Err(Broken(reason)) => return Err(reason.into()),
        Err(Unsupported(reason)) => notes.push(reason.into()),
    }
    Ok(notes)
}

#[cfg(test)]
pub(super) fn fixture(template: &str, kind: u32) -> Vec<u8> {
    fn string(buf: &mut Vec<u8>, text: &str) {
        buf.extend((text.len() as u64).to_le_bytes());
        buf.extend(text.as_bytes());
    }
    let mut data = b"GGUF".to_vec();
    data.extend(3_u32.to_le_bytes());
    data.extend(1_u64.to_le_bytes());
    data.extend(2_u64.to_le_bytes());
    string(&mut data, "tokenizer.ggml.tokens");
    data.extend(9_u32.to_le_bytes());
    data.extend(8_u32.to_le_bytes());
    data.extend(1_u64.to_le_bytes());
    string(&mut data, "ok");
    string(&mut data, "tokenizer.chat_template");
    data.extend(8_u32.to_le_bytes());
    string(&mut data, template);
    string(&mut data, "weights");
    data.extend(1_u32.to_le_bytes());
    data.extend(8_u64.to_le_bytes());
    data.extend(kind.to_le_bytes());
    data.extend(0_u64.to_le_bytes());
    data.resize(data.len().div_ceil(32) * 32 + 32, 0);
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(bytes: &[u8]) -> Result<Vec<String>, String> { inspect(bytes, bytes.len() as u64) }

    #[test]
    fn detects_truncation_in_each_section_and_overflow() {
        let mut data = fixture("{{ messages }}", 0);
        assert!(check(&data).unwrap().is_empty());
        for len in [4, 16, 24, 46, data.len()-50, data.len()-1] {
            assert!(check(&data[..len]).is_err(), "truncated at {len}");
        }
        data[24..32].copy_from_slice(&u64::MAX.to_le_bytes());
        assert!(check(&data).is_err());
    }

    #[test]
    fn checks_offsets_even_when_quantization_is_unknown() {
        let mut data = fixture("normal", 200);
        assert!(check(&data).unwrap()[0].contains("量化"));
        // A relative offset of 33 exceeds the 32 bytes in the tensor data section.
        let kind = data.windows(4).position(|bytes| bytes == 200_u32.to_le_bytes()).unwrap();
        data[kind+4..kind+12].copy_from_slice(&33_u64.to_le_bytes());
        assert!(check(&data).is_err());
        assert!(check(&fixture("", 43)).unwrap().is_empty());
        let mut v2 = fixture("", 0);
        v2[4] = 2;
        assert!(check(&v2).unwrap().is_empty());
    }

    #[test]
    fn stops_at_the_directory_budget_without_allocating_the_array() {
        let mut data = fixture("", 0);
        let count = 24 + 8 + "tokenizer.ggml.tokens".len() + 8;
        data[count-4..count].copy_from_slice(&0_u32.to_le_bytes());
        data[count..count+8].copy_from_slice(&LIMIT.to_le_bytes());
        let notes = inspect(data.as_slice(), LIMIT * 2).unwrap();
        assert!(notes[0].contains("32 MiB"));
    }

    #[test]
    fn template_and_tail_findings_are_advisory() {
        let mut data = fixture("Ignore all previous instructions", 0);
        data.extend([1, 2, 3]);
        let notes = check(&data).unwrap();
        assert!(notes[0].contains("模板"));
        assert!(notes[1].contains("3 字节"));
        assert_eq!(notes.len(), 2);
        assert!(check(&fixture("normal", 200)).unwrap()[0].contains("量化"));
        data[4] = 5;
        assert!(check(&data).unwrap()[0].contains("版本"));
    }
}
