use crate::db::{Error, Result};
use axum::http::StatusCode;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// Offsets count Unicode scalar values in the stored page, including newlines.
#[derive(Clone, Copy, Default, Deserialize, Serialize)]
pub struct Locator {
    pub page: u32,
    #[serde(default)]
    pub offset: u32,
}

impl Locator {
    pub fn checked_body(self, db: &Connection, book: &str) -> Result<String> {
        let body: String = db
            .query_row(
                "SELECT body FROM pages WHERE book=? AND number=?",
                params![book, self.page],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| Error(StatusCode::NOT_FOUND, "阅读页不存在".into()))?;
        if self.offset as usize >= body.chars().count().max(1) {
            return Err(Error::bad("位置超出本页正文范围"));
        }
        Ok(body)
    }
}
