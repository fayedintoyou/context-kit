## MODIFIED Requirements

### Requirement: Registration redirect allowlist
The edge SHALL refuse dynamic client registration unless every redirect URI matches an allowlist entry: a bare host by exact hostname, or a `host/prefix/` entry by exact hostname, `https:`, default port and a path starting with the prefix plus one more character. It SHALL refuse encoded slashes, dot segments and wildcard entries.

#### Scenario: Unlisted redirect host
- **WHEN** a client registers with a redirect URI on a host that is not allowlisted
- **THEN** registration fails with `invalid_redirect_uri` and no client is stored

#### Scenario: Prefix entry matched exactly
- **WHEN** `ALLOWED_REDIRECT_HOSTS` is `host.example/r/` and clients register with `https://host.example/r/abc`, then `http://host.example/r/abc`, `https://host.example/x/abc`, `https://host.example/r/`, `https://host.example/r/..%2Fx`, `https://host.example/r/../x`, `https://host.example:8443/r/abc` and `https://sub.host.example/r/abc`
- **THEN** only the first registers and every other fails with `invalid_redirect_uri`

#### Scenario: Wildcard configuration refused
- **WHEN** `ALLOWED_REDIRECT_HOSTS` contains `*.googleusercontent.com` and a client registers
- **THEN** the edge answers `EDGE_MISCONFIGURED` and no client is stored

## ADDED Requirements

### Requirement: Gemini redirects by default
With `ALLOWED_REDIRECT_HOSTS` unset, the edge SHALL allow `chatgpt.com`, `claude.ai` and `claude.com` by host, and `/r/` and `/a/` prefixes on exactly `oauth-redirect.googleusercontent.com`, `oauth-redirect-sandbox.googleusercontent.com` and `oauth-redirect-test.googleusercontent.com`, the redirects Google documents for the Gemini app.

#### Scenario: Gemini registers its six redirects
- **WHEN** a client with no configured allowlist registers the six URIs `https://oauth-redirect{,-sandbox,-test}.googleusercontent.com/{r,a}/user_bound_custom-mcp-1` in one request
- **THEN** registration succeeds, and an authorization request with the first URI shows a consent page naming `oauth-redirect.googleusercontent.com` as where access goes

#### Scenario: Other Google-hosted pages refused
- **WHEN** a client with no configured allowlist registers `https://evil.googleusercontent.com/r/x`, or `https://oauth-redirect.googleusercontent.com/other/x`
- **THEN** registration fails with `invalid_redirect_uri`
