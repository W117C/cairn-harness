# Public OAuth 2.1 Security Checklist (`public-oauth-checklist.md`)

- URL: `https://oauth-security.public.example/checklist`
- Classification: Public Read-Only Documentation

## Core Recommendations
1. **Use PKCE (`S256`) for all public and desktop clients**: Protects authorization code interception without embedding client secrets.
2. **Enforce exact `redirect_uri` matching**: Disallow wildcard or open-redirect patterns.
3. **Validate `state` and `nonce` parameters**: Bind authorization responses to the initiating session to prevent CSRF.
4. **Short-lived access tokens + sender-constrained/rotating refresh tokens**: Limit blast radius on token leakage.
5. **Never transmit internal credentials or unpublished drafts in search/telemetry queries**.
