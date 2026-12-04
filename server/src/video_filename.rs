use crate::db::{Error, Result};
use regex_lite::{Regex, RegexBuilder};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path, sync::LazyLock};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Naming {
    pub pattern: Option<String>,
    pub year: Option<u16>,
    #[serde(default)]
    pub strip_leading_number: bool,
}

fn compile(expr: &str) -> Result<Regex> {
    if expr.chars().count() > 1000 {
        return Err(Error::bad("文件名正则最多 1000 字符"));
    }
    let re = RegexBuilder::new(expr)
        .case_insensitive(true)
        .size_limit(64 * 1024)
        .nest_limit(32)
        .build()
        .map_err(|e| Error::bad(format!("文件名正则无效：{e}")))?;
    let mut fields = re.capture_names().flatten().peekable();
    if fields.peek().is_none() {
        return Err(Error::bad(
            "文件名正则需要至少一个具名字段，例如 (?<name>.+)",
        ));
    }
    for field in fields {
        if !matches!(
            field,
            "name" | "title" | "show" | "year" | "season" | "episode" | "order" | "edition"
        ) {
            return Err(Error::bad(format!("未知文件名字段：{field}")));
        }
    }
    Ok(re)
}

impl Naming {
    pub fn check(&mut self) -> Result<()> {
        if self.year.is_some_and(|y| !(1..=9999).contains(&y)) {
            return Err(Error::bad("覆盖年份须为 1 至 9999 的整数"));
        }
        self.pattern = self.pattern.take().filter(|s| !s.trim().is_empty());
        if let Some(p) = &self.pattern {
            compile(p)?;
        }
        Ok(())
    }
}

// The filename values approved for an original are independent of live NFO and manual edits.
#[derive(Default, Serialize, PartialEq, Eq, Clone)]
pub struct Fields {
    pub title: Option<String>,
    pub cleaned: Option<String>,
    pub year: Option<u16>,
    pub edition: Option<String>,
    pub order: Option<u32>,
}

impl Fields {
    pub fn read(db: &Connection, id: &str) -> Result<Self> {
        Ok(db.prepare_cached("SELECT title,cleaned,year,edition,sort_order FROM video_filename_fields WHERE video=?")?
            .query_row([id],|r| Ok(Self{title:r.get(0)?,cleaned:r.get(1)?,year:r.get(2)?,edition:r.get(3)?,order:r.get(4)?})).optional()?.unwrap_or_default())
    }
    pub fn save(&self, db: &Connection, id: &str) -> Result<()> {
        if self == &Self::default() {
            db.execute("DELETE FROM video_filename_fields WHERE video=?", [id])?;
        } else {
            db.execute("INSERT INTO video_filename_fields(video,title,cleaned,year,edition,sort_order) VALUES(?,?,?,?,?,?)
            ON CONFLICT(video) DO UPDATE SET title=excluded.title,cleaned=excluded.cleaned,year=excluded.year,edition=excluded.edition,sort_order=excluded.sort_order",
            params![id,self.title,self.cleaned,self.year,self.edition,self.order])?;
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct Parsed {
    pub fields: Fields,
    pub show: Option<String>,
    pub season: Option<u16>,
    pub season_name: Option<String>,
    pub episode: Option<u16>,
    pub note: Option<String>,
    pub review: bool,
}

static LEADING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*(?:\[[0-9]{1,4}\]|【[0-9]{1,4}】|[0-9]{1,4}[ ._-]+)\s*").unwrap()
});

pub fn parse(
    path: &Path,
    rule: Option<&Naming>,
    cache: &mut HashMap<String, Regex>,
) -> Result<Parsed> {
    let mut result = Parsed::default();
    let Some(rule) = rule else { return Ok(result) };
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if let Some(expr) = &rule.pattern {
        if !cache.contains_key(expr) {
            cache.insert(expr.clone(), compile(expr)?);
        }
        if let Some(caps) = cache[expr].captures(name) {
            let text = |key: &str, max: usize| {
                caps.name(key)
                    .map(|m| m.as_str().trim())
                    .filter(|s| {
                        !s.is_empty()
                            && s.chars().count() <= max
                            && !s.chars().any(char::is_control)
                    })
                    .map(str::to_owned)
            };
            let number = |key: &str, min: u32, max: u32| {
                text(key, 16)?
                    .parse::<u32>()
                    .ok()
                    .filter(|n| (min..=max).contains(n))
            };
            result.fields.title = text("name", 240).or_else(|| text("title", 240));
            result.fields.year = number("year", 1, 9999).map(|n| n as u16);
            result.fields.order = number("order", 0, 100000);
            result.fields.edition = text("edition", 80);
            result.show = text("show", 240);
            if let Some(s) = text("season", 80) {
                if s.bytes().all(|b| b.is_ascii_digit()) {
                    result.season = number("season", 0, 999).map(|n| n as u16);
                } else if let Some(n) = crate::episode_names::season_folder(&s) {
                    result.season = Some(n);
                } else {
                    result.season = Some(0);
                    result.season_name = Some(s);
                }
            }
            result.episode = number("episode", 1, 9999).map(|n| n as u16);
            let invalid: Vec<_> = [
                ("year", result.fields.year.is_some()),
                ("episode", result.episode.is_some()),
                ("season", result.season.is_some()),
                ("order", result.fields.order.is_some()),
                ("name", text("name", 240).is_some()),
                ("title", text("title", 240).is_some()),
                ("edition", result.fields.edition.is_some()),
                ("show", result.show.is_some()),
            ]
            .into_iter()
            .filter(|(key, valid)| {
                !valid
                    && caps
                        .name(key)
                        .is_some_and(|m| !m.as_str().trim().is_empty())
            })
            .map(|(key, _)| key)
            .collect();
            result.review = !invalid.is_empty();
            result.note = Some(if result.review {
                format!("文件名正则已匹配，字段值无效：{}", invalid.join("、"))
            } else {
                "文件名正则已匹配".into()
            });
        } else {
            result.review = true;
            result.note = Some("文件名正则未匹配，采用其余识别依据".into());
        }
    }
    if rule.strip_leading_number {
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let source = result.fields.title.as_deref().unwrap_or(stem);
        // Numbered Chinese libraries also use names such as 003山路 without a separator.
        let end = LEADING.find(source).map(|m| m.end()).or_else(|| {
            let digits = source.bytes().take_while(u8::is_ascii_digit).count();
            let ch = source[digits..].chars().next()?;
            ((1..=4).contains(&digits) && ('\u{3400}'..='\u{9fff}').contains(&ch)).then_some(digits)
        });
        if let Some(end) = end {
            let title = source[end..].trim();
            if !title.is_empty() {
                if result.fields.title.is_some() {
                    result.fields.title = Some(title.to_owned());
                } else {
                    result.fields.cleaned = Some(title.to_owned());
                }
            }
        }
    }
    result.fields.year = rule.year.or(result.fields.year);
    Ok(result)
}
