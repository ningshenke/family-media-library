use regex_lite::Regex;
use std::sync::LazyLock;

static FULL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)(?:s([0-9]{1,3})[ ._-]*e([0-9]{1,4})|(?:^|[ ._(-])([0-9]{1,2})x([0-9]{1,3})|第([0-9零〇一二两三四五六七八九十百千]+)季[ ._-]*第([0-9零〇一二两三四五六七八九十百千]+)[集话話])"
).unwrap()
});
static SEASON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:s(?:eason)?[ ._-]*([0-9]{1,3})|第([0-9零〇一二两三四五六七八九十百千]+)季)$",
    )
    .unwrap()
});
static SINGLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)^(?:(?:ep?|episode)[ ._-]*([0-9]{1,4})|第([0-9零〇一二两三四五六七八九十百千]+)[集话話]|([0-9]{1,3})(?:$|[ ._-]))"
).unwrap()
});
static RANGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)^(?:[ ._]*e(?:p)?[0-9]|[ ._+&-]*(?:至|到|~|～|[-–+&、])[ ._-]*(?:s[0-9]+e|ep?|第)?[0-9零〇一二两三四五六七八九十百千]|[ ._-]*第[0-9零〇一二两三四五六七八九十百千]+集)"
).unwrap()
});

pub(crate) fn number(s: &str) -> Option<u16> {
    if s.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse().ok();
    }
    let mut total = 0u16;
    let mut part = 0u16;
    for ch in s.chars() {
        if let Some(unit) = match ch {
            '十' => Some(10),
            '百' => Some(100),
            '千' => Some(1000),
            _ => None,
        } {
            total = total.checked_add(part.max(1).checked_mul(unit)?)?;
            part = 0;
        } else {
            let digit = "零一二三四五六七八九"
                .chars()
                .position(|d| d == ch)
                .or(match ch {
                    '〇' => Some(0),
                    '两' => Some(2),
                    _ => None,
                })?;
            part = part.checked_mul(10)?.checked_add(digit as u16)?;
        }
    }
    total.checked_add(part)
}

pub fn season_folder(s: &str) -> Option<u16> {
    if s.eq_ignore_ascii_case("specials") || s == "特别篇" {
        return Some(0);
    }
    let caps = SEASON.captures(s)?;
    number(caps.get(1).or_else(|| caps.get(2))?.as_str()).filter(|&n| n <= 999)
}

pub struct Episode<'a> {
    pub season: u16,
    pub explicit_season: bool,
    pub episode: u16,
    pub prefix: &'a str,
}

pub fn episode(stem: &str, season: Option<u16>) -> Option<Episode<'_>> {
    if let Some(caps) = FULL.captures(stem) {
        let m = caps.get(0)?;
        let tail = &stem[m.end()..];
        if tail.starts_with(|c: char| c.is_ascii_digit())
            || RANGE.is_match(tail)
            || FULL.is_match(tail)
        {
            return None;
        }
        let (s, e) = [(1, 2), (3, 4), (5, 6)]
            .into_iter()
            .find_map(|(s, e)| Some((caps.get(s)?, caps.get(e)?)))?;
        return Some(Episode {
            explicit_season: true,
            season: number(s.as_str()).filter(|&n| n <= 999)?,
            episode: number(e.as_str()).filter(|&n| (1..=9999).contains(&n))?,
            prefix: stem[..m.start()]
                .trim_matches(|c: char| c.is_whitespace() || "._-([【".contains(c)),
        });
    }
    let caps = SINGLE.captures(stem)?;
    let digits = (1..=3).find_map(|i| caps.get(i))?;
    let tail = &stem[caps.get(0)?.end()..];
    if tail.starts_with(|c: char| c.is_ascii_digit())
        || RANGE.is_match(tail)
        || (caps.get(3).is_some() && RANGE.is_match(&stem[digits.end()..]))
    {
        return None;
    }
    Some(Episode {
        explicit_season: false,
        season: season?,
        episode: number(digits.as_str()).filter(|&n| (1..=9999).contains(&n))?,
        prefix: "",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_season_and_episode_without_splitting_ranges() {
        for (name, season, ep) in [
            ("山海 S02E03", 2, 3),
            ("山海.1x02", 1, 2),
            ("山海第一季第十二集", 1, 12),
            ("EP09", 2, 9),
            ("03", 2, 3),
        ] {
            let parsed = episode(name, Some(2)).unwrap();
            assert_eq!((parsed.season, parsed.episode), (season, ep));
        }
        for name in [
            "S01E01-E02",
            "S01E01E02",
            "S01E01-02",
            "01-02",
            "第一季第二集至第三集",
            "1920x1080",
        ] {
            assert!(episode(name, Some(2)).is_none(), "{name}");
        }
        assert!(episode("1917", None).is_none());
        assert_eq!(season_folder("第二十季"), Some(20));
    }
}
