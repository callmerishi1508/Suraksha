# Privacy and security validation

**Local workflow foundation: GREEN**

Current tests validate workspace/site isolation, viewer/admin permissions,
session and CSRF boundaries, exact local Origin handling, scoped incident and
evidence access, retention expiry, append-only audit and model provenance.

The current semantic slice does not emit identity or face-recognition results.
Deployment-specific redaction, MFA/SSO, enterprise secrets management and
Windows release verification remain separate Yellow/Orange maturity work.
