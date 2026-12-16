//! Compile-time build identity shared by both About surfaces.
//!
//! `build.rs` emits `OMD_BUILD_DATE`; every reader goes through this module so
//! the in-app dialog and the native macOS panel cannot disagree.
//!
//! The author/copyright constants mirror `apps/desktop/src/constants.ts` and
//! `tauri.conf.json`; `test/crossLayerConstants.test.ts` fails when they drift.

/// UTC date (`YYYY-MM-DD`) of the build that produced this binary.
pub const BUILD_DATE: &str = env!("OMD_BUILD_DATE");

/// Project author, shown by the native macOS About panel.
pub const AUTHOR_NAME: &str = "Qing Zee";

/// Copyright holder written into the About panels and the bundle metadata.
pub const COPYRIGHT_HOLDER: &str = "Qing Zee and the oh-my-md contributors";

/// SPDX identifier of the shipped license.
pub const LICENSE_NAME: &str = "Apache-2.0";

/// Returns `© <build year> <holder>`.
///
/// The year follows the build date, so a release cut in a new year does not
/// keep describing itself with the previous year's copyright.
pub fn copyright_line() -> String {
    let year = BUILD_DATE.split('-').next().unwrap_or("2026");
    format!("© {year} {COPYRIGHT_HOLDER}")
}

/// Returns the build date to the About dialog.
#[tauri::command]
pub fn app_build_date() -> &'static str {
    BUILD_DATE
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_date_is_an_iso_utc_day() {
        let parts: Vec<&str> = BUILD_DATE.split('-').collect();
        assert_eq!(parts.len(), 3, "expected YYYY-MM-DD, got {BUILD_DATE}");
        assert_eq!(parts[0].len(), 4);
        assert_eq!(parts[1].len(), 2);
        assert_eq!(parts[2].len(), 2);
        let month: u32 = parts[1].parse().expect("month is numeric");
        let day: u32 = parts[2].parse().expect("day is numeric");
        assert!(
            (1..=12).contains(&month),
            "month out of range: {BUILD_DATE}"
        );
        assert!((1..=31).contains(&day), "day out of range: {BUILD_DATE}");
    }

    #[test]
    fn copyright_line_names_the_author_and_uses_the_build_year() {
        let line = copyright_line();
        assert_eq!(
            line,
            format!(
                "© {} {COPYRIGHT_HOLDER}",
                BUILD_DATE.split('-').next().unwrap()
            )
        );
        assert!(line.contains(AUTHOR_NAME), "{line}");
        assert!(!line.contains("Contributors"), "{line}");
    }
}
