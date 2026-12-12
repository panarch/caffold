use axum::http::uri::Authority;
use std::str::FromStr;
use url::Url;

pub(super) fn same_origin_host(origin: &str, request_host: &str) -> bool {
    let Ok(origin) = Url::parse(origin) else {
        return false;
    };
    let Ok(authority) = Authority::from_str(request_host) else {
        return false;
    };

    if !matches!(origin.scheme(), "http" | "https")
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
        || !origin.username().is_empty()
        || origin.password().is_some()
    {
        return false;
    }

    let Some(origin_host) = origin.host_str() else {
        return false;
    };
    if !origin_host.eq_ignore_ascii_case(authority.host()) {
        return false;
    }

    let request_port = authority.port_u16().or_else(|| match origin.scheme() {
        "http" => Some(80),
        "https" => Some(443),
        _ => None,
    });
    request_port == origin.port_or_known_default()
}

#[cfg(test)]
mod tests {
    use super::same_origin_host;

    #[test]
    fn matches_the_request_host_and_its_default_or_explicit_port() {
        assert!(same_origin_host("http://127.0.0.1:5178", "127.0.0.1:5178"));
        assert!(same_origin_host(
            "https://studio.tail7c2e.ts.net",
            "studio.tail7c2e.ts.net"
        ));
        assert!(same_origin_host(
            "https://studio.tail7c2e.ts.net",
            "studio.tail7c2e.ts.net:443"
        ));
        assert!(same_origin_host("http://STUDIO.local", "studio.local:80"));

        assert!(!same_origin_host("http://127.0.0.1:5178", "127.0.0.1:5179"));
        assert!(!same_origin_host(
            "http://elsewhere.example",
            "127.0.0.1:5178"
        ));
    }

    #[test]
    fn requires_a_web_origin_and_a_parseable_request_host() {
        assert!(!same_origin_host("null", "127.0.0.1:5178"));
        assert!(!same_origin_host("http://127.0.0.1:5178", "not a host"));
        assert!(!same_origin_host("file:///etc", "127.0.0.1:5178"));

        assert!(!same_origin_host(
            "http://127.0.0.1:5178/path",
            "127.0.0.1:5178"
        ));
        assert!(!same_origin_host(
            "http://127.0.0.1:5178/?a=1",
            "127.0.0.1:5178"
        ));
        assert!(!same_origin_host(
            "http://127.0.0.1:5178/#anchor",
            "127.0.0.1:5178"
        ));

        assert!(!same_origin_host(
            "http://user@127.0.0.1:5178",
            "127.0.0.1:5178"
        ));
    }
}
