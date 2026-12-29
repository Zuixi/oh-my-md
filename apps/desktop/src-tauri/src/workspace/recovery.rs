use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

use crate::auth_scope::simplify_path_str;

use super::config_dir;

const HEADER_MAGIC: &str = "OMD-RECOVERY 1\n";

const MAX_HEADER_BYTES: u64 = 4096;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct RecoveryRecord {
    pub key: String,
    pub label: String,
    pub path: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryContents {
    pub path: Option<String>,
    pub contents: String,
    pub base_fingerprint: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RecoveryHeader {
    path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base_fingerprint: Option<String>,
}

pub fn recovery_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("OMD_RECOVERY_DIR") {
        return PathBuf::from(dir);
    }
    config_dir().join("recovery")
}

pub fn write_recovery(
    key: String,
    path: Option<String>,
    contents: String,
    base_fingerprint: Option<String>,
) -> Result<(), String> {
    let dir = recovery_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = path.map(|p| simplify_path_str(&p));
    let header = serde_json::to_string(&RecoveryHeader {
        path,
        base_fingerprint,
    })
    .map_err(|e| e.to_string())?;
    crate::scoped_io::atomic_write_slices(
        &dir.join(valid_key(&key)?),
        &[
            HEADER_MAGIC.as_bytes(),
            header.as_bytes(),
            b"\n",
            contents.as_bytes(),
        ],
    )
}

pub fn list_recoveries() -> Result<Vec<RecoveryRecord>, String> {
    let dir = recovery_dir();
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut records = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = envelope_path(&entry.path());
        records.push(RecoveryRecord {
            label: path.clone().unwrap_or_else(|| name.clone()),
            key: name,
            path,
        });
    }
    records.sort_by(|a, b| a.key.cmp(&b.key));
    Ok(records)
}

pub fn read_recovery(key: String) -> Result<RecoveryContents, String> {
    let mut raw =
        fs::read_to_string(recovery_dir().join(valid_key(&key)?)).map_err(|e| e.to_string())?;
    let (header, body_offset) = split_envelope(&raw);
    if body_offset > 0 {
        raw.drain(..body_offset);
    }
    Ok(RecoveryContents {
        path: header.path.map(|path| simplify_path_str(&path)),
        contents: raw,
        base_fingerprint: header.base_fingerprint,
    })
}

pub fn clear_recovery(key: String) -> Result<(), String> {
    let path = recovery_dir().join(valid_key(&key)?);
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn envelope_path(file: &Path) -> Option<String> {
    let mut file = fs::File::open(file).ok()?;
    let mut magic = [0_u8; HEADER_MAGIC.len()];
    file.read_exact(&mut magic).ok()?;
    if magic != HEADER_MAGIC.as_bytes() {
        return None;
    }
    let mut header = String::new();
    BufReader::new(file)
        .take(MAX_HEADER_BYTES)
        .read_line(&mut header)
        .ok()?;
    serde_json::from_str::<RecoveryHeader>(header.trim_end())
        .ok()
        .and_then(|header| header.path)
        .map(|path| simplify_path_str(&path))
}

fn split_envelope(raw: &str) -> (RecoveryHeader, usize) {
    let Some(rest) = raw.strip_prefix(HEADER_MAGIC) else {
        return (RecoveryHeader::default(), 0);
    };
    let Some((header, _body)) = rest.split_once('\n') else {
        return (RecoveryHeader::default(), 0);
    };
    match serde_json::from_str::<RecoveryHeader>(header) {
        Ok(parsed) => (parsed, HEADER_MAGIC.len() + header.len() + 1),
        Err(_) => (RecoveryHeader::default(), 0),
    }
}

const MAX_KEY_BYTES: usize = 255;

fn valid_key(key: &str) -> Result<&str, String> {
    let invalid = key.is_empty()
        || key.len() > MAX_KEY_BYTES
        || key == "."
        || key == ".."
        || key.contains('/')
        || key.contains('\\')
        || key.contains('\0')
        || key.contains(':');
    if invalid {
        return Err("recovery key is invalid".into());
    }
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::config_env_guard;

    fn tmp(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("omd-recovery-{name}-{}", std::process::id()))
    }

    fn reset_dir(path: &PathBuf) {
        fs::remove_dir_all(path).ok();
        fs::create_dir_all(path).unwrap();
    }

    #[test]
    fn recovery_dir_defaults_under_config_dir() {
        let _guard = config_env_guard();
        let dir = tmp("config-recovery");
        reset_dir(&dir);
        std::env::set_var("OMD_CONFIG_DIR", &dir);
        let had_recovery = std::env::var_os("OMD_RECOVERY_DIR");
        std::env::remove_var("OMD_RECOVERY_DIR");

        assert_eq!(recovery_dir(), dir.join("recovery"));

        if let Some(v) = had_recovery {
            std::env::set_var("OMD_RECOVERY_DIR", v);
        }
        std::env::remove_var("OMD_CONFIG_DIR");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn recovery_payloads_serialize_with_the_documented_field_names() {
        let record = serde_json::to_string(&RecoveryRecord {
            key: "untitled_main_1".into(),
            label: "/notes/one.md".into(),
            path: Some("/notes/one.md".into()),
        })
        .unwrap();
        assert_eq!(
            record,
            r#"{"key":"untitled_main_1","label":"/notes/one.md","path":"/notes/one.md"}"#
        );
        let contents = serde_json::to_string(&RecoveryContents {
            path: None,
            contents: "draft".into(),
            base_fingerprint: Some("blake3:abc".into()),
        })
        .unwrap();
        assert_eq!(
            contents,
            r#"{"path":null,"contents":"draft","baseFingerprint":"blake3:abc"}"#
        );
    }

    #[test]
    fn recovery_roundtrip_keeps_the_base_fingerprint_and_reads_older_headers() {
        let _guard = config_env_guard();
        let dir = tmp("recovery-base");
        reset_dir(&dir);
        std::env::set_var("OMD_RECOVERY_DIR", &dir);
        write_recovery(
            "based".into(),
            Some("/notes/one.md".into()),
            "draft".into(),
            Some("blake3:abc".into()),
        )
        .unwrap();
        let based = read_recovery("based".into()).unwrap();
        assert_eq!(based.base_fingerprint.as_deref(), Some("blake3:abc"));
        assert_eq!(based.contents, "draft");
        assert_eq!(
            list_recoveries().unwrap()[0].path.as_deref(),
            Some("/notes/one.md")
        );

        fs::write(
            dir.join("older"),
            format!("{HEADER_MAGIC}{{\"path\":\"/notes/two.md\"}}\nbody"),
        )
        .unwrap();
        let older = read_recovery("older".into()).unwrap();
        assert_eq!(older.path.as_deref(), Some("/notes/two.md"));
        assert_eq!(older.base_fingerprint, None);
        assert_eq!(older.contents, "body");

        std::env::remove_var("OMD_RECOVERY_DIR");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn recovery_roundtrip_keeps_the_document_path() {
        let _guard = config_env_guard();
        let dir = tmp("recovery");
        reset_dir(&dir);
        std::env::set_var("OMD_RECOVERY_DIR", &dir);
        let path = Some("/notes/one.md".to_string());
        write_recovery("_notes_one.md".into(), path.clone(), "draft".into(), None).unwrap();
        write_recovery(
            "_notes_one.md".into(),
            path.clone(),
            "newer draft".into(),
            None,
        )
        .unwrap();
        fs::write(dir.join(".tmp012345"), "garbage").unwrap();
        let listed = list_recoveries().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].key, "_notes_one.md");
        assert_eq!(listed[0].label, "/notes/one.md");
        assert_eq!(listed[0].path, path);
        let read = read_recovery("_notes_one.md".into()).unwrap();
        assert_eq!(read.path, path);
        assert_eq!(read.contents, "newer draft");
        clear_recovery("_notes_one.md".into()).unwrap();
        assert!(list_recoveries().unwrap().is_empty());
        std::env::remove_var("OMD_RECOVERY_DIR");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn reads_a_legacy_headerless_draft_as_raw_contents() {
        let _guard = config_env_guard();
        let dir = tmp("recovery-legacy");
        reset_dir(&dir);
        std::env::set_var("OMD_RECOVERY_DIR", &dir);
        fs::write(dir.join("untitled_1"), "old draft").unwrap();

        let listed = list_recoveries().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, None);
        let read = read_recovery("untitled_1".into()).unwrap();
        assert_eq!(read.path, None);
        assert_eq!(read.contents, "old draft");

        std::env::remove_var("OMD_RECOVERY_DIR");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn recovery_keys_are_single_portable_file_names() {
        assert_eq!(
            valid_key("_notes_a..b.md_0123456789abcdef").unwrap(),
            "_notes_a..b.md_0123456789abcdef"
        );
        assert!(valid_key("..").is_err());
        assert!(valid_key(".").is_err());
        assert!(valid_key("").is_err());
        assert!(valid_key("a/b").is_err());
        assert!(valid_key("a\\b").is_err());
        assert!(valid_key("a:b").is_err());
        assert!(valid_key("a\0b").is_err());
        assert!(valid_key(&"a".repeat(MAX_KEY_BYTES)).is_ok());
        assert!(valid_key(&"a".repeat(MAX_KEY_BYTES + 1)).is_err());
    }

    #[test]
    fn lists_a_single_line_legacy_draft_without_a_path() {
        let _guard = config_env_guard();
        let dir = tmp("recovery-single-line");
        reset_dir(&dir);
        std::env::set_var("OMD_RECOVERY_DIR", &dir);
        let huge = "x".repeat(2 * 1024 * 1024);
        fs::write(dir.join("untitled_1"), &huge).unwrap();

        let listed = list_recoveries().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, None);
        assert_eq!(read_recovery("untitled_1".into()).unwrap().contents, huge);

        std::env::remove_var("OMD_RECOVERY_DIR");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn preserves_a_draft_whose_header_is_corrupt() {
        let _guard = config_env_guard();
        let dir = tmp("recovery-corrupt");
        reset_dir(&dir);
        std::env::set_var("OMD_RECOVERY_DIR", &dir);
        fs::write(
            dir.join("untitled_1"),
            format!("{HEADER_MAGIC}{{not json}}\nbody"),
        )
        .unwrap();

        let read = read_recovery("untitled_1".into()).unwrap();
        assert_eq!(read.path, None);
        assert_eq!(read.contents, format!("{HEADER_MAGIC}{{not json}}\nbody"));

        std::env::remove_var("OMD_RECOVERY_DIR");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn roundtrip_covers_headed_headerless_multibyte_utf8_and_empty_drafts() {
        let _guard = config_env_guard();
        let dir = tmp("recovery-variants");
        reset_dir(&dir);
        std::env::set_var("OMD_RECOVERY_DIR", &dir);

        write_recovery(
            "headed_path".into(),
            Some("/notes/文档-🦀.md".into()),
            "# Heading\nBody line".into(),
            None,
        )
        .unwrap();
        let headed = read_recovery("headed_path".into()).unwrap();
        assert_eq!(headed.path.as_deref(), Some("/notes/文档-🦀.md"));
        assert_eq!(headed.contents, "# Heading\nBody line");

        write_recovery("headed_untitled".into(), None, "untitled".into(), None).unwrap();
        let untitled = read_recovery("headed_untitled".into()).unwrap();
        assert_eq!(untitled.path, None);
        assert_eq!(untitled.contents, "untitled");

        let utf8_body = "中文测试 🦀🎉\n第二行 — café naïve €";
        write_recovery(
            "utf8_draft".into(),
            Some("/笔记/草稿.md".into()),
            utf8_body.into(),
            None,
        )
        .unwrap();
        let utf8_read = read_recovery("utf8_draft".into()).unwrap();
        assert_eq!(utf8_read.path.as_deref(), Some("/笔记/草稿.md"));
        assert_eq!(utf8_read.contents, utf8_body);

        write_recovery(
            "empty_draft".into(),
            Some("/notes/empty.md".into()),
            "".into(),
            None,
        )
        .unwrap();
        let empty_read = read_recovery("empty_draft".into()).unwrap();
        assert_eq!(empty_read.path.as_deref(), Some("/notes/empty.md"));
        assert_eq!(empty_read.contents, "");

        let legacy_utf8 = "旧版草稿 🚀\n无头部";
        fs::write(dir.join("legacy_utf8"), legacy_utf8).unwrap();
        let legacy_read = read_recovery("legacy_utf8".into()).unwrap();
        assert_eq!(legacy_read.path, None);
        assert_eq!(legacy_read.contents, legacy_utf8);

        std::env::remove_var("OMD_RECOVERY_DIR");
        fs::remove_dir_all(dir).ok();
    }
}
