use crate::edition_html::OfflineLinks;
use cssparser::{ParseError, Parser, ParserInput, Token};

/// Preserve authored CSS while translating archive references, including escaped URLs and imports.
pub(super) fn rewrite(
    css: &str,
    document: &str,
    links: &OfflineLinks<'_>,
) -> crate::db::Result<String> {
    let mut input = ParserInput::new(css);
    let mut parser = Parser::new(&mut input);
    let mut result = String::with_capacity(css.len());
    tokens(&mut parser, document, links, 0, false, &mut result)
        .map_err(|_| crate::db::Error::bad("出版样式展开后过大或嵌套过深，可选择下载文字页"))?;
    Ok(result)
}

fn tokens<'i>(
    input: &mut Parser<'i, '_>,
    path: &str,
    links: &OfflineLinks<'_>,
    depth: usize,
    image_set: bool,
    out: &mut String,
) -> Result<(), ParseError<'i, ()>> {
    if depth > 96 {
        return Err(input.new_custom_error(()));
    }
    let mut import = false;
    loop {
        if out.len() > 32 * 1024 * 1024 {
            return Err(input.new_custom_error(()));
        }
        let start = input.position();
        let Ok(token) = input.next_including_whitespace_and_comments().cloned() else {
            break;
        };
        let raw = input.slice_from(start);
        match token {
            Token::AtKeyword(ref name) if name.eq_ignore_ascii_case("import") => {
                import = true;
                out.push_str(raw);
                continue;
            }
            Token::WhiteSpace(_) | Token::Comment(_) => {
                out.push_str(raw);
                continue;
            }
            Token::QuotedString(ref value) if import || image_set => {
                cssparser::serialize_string(&links.url(path, value), out).expect("string");
            }
            Token::UnquotedUrl(ref value) => write_url(out, &links.url(path, value)),
            Token::Function(ref name) if name.eq_ignore_ascii_case("url") => {
                let value = input
                    .parse_nested_block(|p| Ok(p.expect_string_cloned()?))
                    .map_or_else(
                        |_: ParseError<'_, ()>| "about:blank".into(),
                        |v| links.url(path, &v),
                    );
                write_url(out, &value);
            }
            Token::Function(_)
            | Token::ParenthesisBlock
            | Token::SquareBracketBlock
            | Token::CurlyBracketBlock => {
                let end = match token {
                    Token::SquareBracketBlock => ']',
                    Token::CurlyBracketBlock => '}',
                    _ => ')',
                };
                let images = matches!(&token, Token::Function(n) if n.eq_ignore_ascii_case("image-set") || n.eq_ignore_ascii_case("-webkit-image-set"));
                out.push_str(raw);
                input.parse_nested_block(|p| tokens(p, path, links, depth + 1, images, out))?;
                out.push(end);
            }
            _ => out.push_str(raw),
        }
        import = false;
    }
    Ok(())
}

fn write_url(out: &mut String, value: &str) {
    out.push_str("url(");
    cssparser::serialize_string(value, out).expect("string");
    out.push(')');
}
