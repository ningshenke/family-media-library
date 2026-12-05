use super::*;
use std::collections::BTreeMap;

const PAGE: usize = 80;

#[derive(Deserialize)]
pub struct Browse {
    id: String,
    path: String,
    #[serde(default)]
    folder: String,
    #[serde(default)]
    after: String,
    #[serde(default)]
    q: String,
}

// Keep at most one page and a lookahead, including in large unsorted bind mounts.
fn visible(dir: &Directory, kind: Kind, query: &Browse) -> Result<(BTreeMap<String, bool>, bool)> {
    let mut entries = BTreeMap::new();
    let suffix = Path::new(&query.path)
        .extension()
        .and_then(|s| s.to_str())
        .ok_or_else(|| Error::bad("此原件没有可匹配的扩展名"))?;
    let filter = query.q.trim().to_lowercase();
    for entry in fs::read_dir(dir.child("."))? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let inbox = kind.audio() && query.folder.is_empty() && name == INBOX;
        if name <= query.after
            || (!inbox && portable_name(&name).is_err())
            || (!filter.is_empty() && !name.to_lowercase().contains(&filter))
        {
            continue;
        }
        let ty = match entry.file_type() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            result => result?,
        };
        if !ty.is_dir()
            && (!ty.is_file()
                || inbox
                || !Path::new(&name)
                    .extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.eq_ignore_ascii_case(suffix)))
        {
            continue;
        }
        entries.insert(name, ty.is_dir());
        if entries.len() > PAGE + 1 {
            entries.pop_last();
        }
    }
    let more = entries.len() > PAGE;
    if more {
        entries.pop_last();
    }
    Ok((entries, more))
}

pub async fn browse(
    State(store): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Query(query): Query<Browse>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = store.clone();
    store.work(move |db| {
        user(db, &key)?.require_admin()?;
        if query.q.chars().count() > 160 || query.after.len() > 220 || query.path.len() > 2300 {
            return Err(Error::bad("文件筛选范围无效"));
        }
        let dir = directory(kind.root(&paths)?, kind, &query.folder)?;
        let (page, more) = visible(&dir, kind, &query)?;
        let after = page.keys().next_back().cloned();

        // Index ownership is only a preview. The separate confirmation reopens
        // the exact file and checks its digest and both records before writing.
        let tx = db.transaction()?;
        user(&tx, &key)?.require_admin()?;
        let source = if kind.audio() {
            let source = audio(&tx, kind, &query.id)?;
            if source.path != query.path { return Err(unavailable()); }
            Some(source)
        } else {
            content_id(&tx, kind, &query.id, &query.path)?;
            None
        };
        let mut indexed = tx.prepare(&format!("SELECT item,digest FROM ({}) WHERE path=?",kind.catalog()))?;
        let mut entries = Vec::with_capacity(page.len());
        for (name, folder) in page {
            let meta = match fs::symlink_metadata(dir.child(&name)) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                result => result?,
            };
            if folder && meta.is_dir() {
                entries.push(json!({"name":name,"directory":true}));
            } else if !folder && meta.is_file() {
                let path = relative(&query.folder, &name);
                let owner: Option<(String,String)> = indexed.query_row([&path], |r| Ok((r.get(0)?,r.get(1)?))).optional()?;
                let mut replace = None;
                if let (Some(source),Some((id,digest))) = (&source,&owner)
                    && !source.available && id != &query.id && *digest == source.digest {
                    let assigned = audio(&tx,kind,id)?;
                    replace = Some(json!({"id":id,"revision":assigned.revision,"sourceRevision":source.revision}));
                }
                entries.push(json!({"name":name,"directory":false,"size":meta.len(),"indexed":owner.is_some(),"replace":replace}));
            }
        }
        Ok(Json(json!({"entries":entries,"next":if more { after } else { None }})))
    }).await
}
