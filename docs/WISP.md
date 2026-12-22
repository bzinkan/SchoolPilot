# Written Information Security Program (WISP)

**Company:** Schoolpilot
**Effective Date:** April 12, 2026
**Last Reviewed:** August 23, 2026
**Owner:** Security & Privacy Officer (security@school-pilot.net)
**Review Cycle:** Annual, or after any material change or security incident

---

## 1. Purpose and Scope

This Written Information Security Program (WISP) establishes administrative, technical, and physical safeguards designed to protect the confidentiality, integrity, and availability of **Personally Identifiable Information (PII)** — including student education records covered by FERPA and data of children under 13 covered by COPPA — handled by Schoolpilot ("the Company") across its products: ClassPilot, PassPilot, and GoPilot.

This program applies to all Schoolpilot employees, contractors, systems, networks, and third-party service providers that access, process, or store customer data.

## 2. Roles and Responsibilities

| Role | Responsibilities |
|------|------------------|
| **Security & Privacy Officer** | Owns this WISP; annual review; incident response coordination; vendor security reviews. Contact: security@school-pilot.net |
| **Engineering Lead** | Implements technical controls; code review for security; maintains dependency hygiene |
| **All Personnel** | Follow security policies; report suspected incidents immediately; complete annual security awareness training |

## 3. Data Classification

| Classification | Examples | Handling |
|----------------|----------|----------|
| **Restricted** | Student PII, education records, authentication credentials, API keys | Encrypted at rest and in transit; access logged; least-privilege access |
| **Confidential** | School configuration, internal business data | Access-controlled; not publicly accessible |
| **Public** | Marketing pages, documentation, privacy policy | No restrictions |

## 4. Administrative Safeguards

### 4.1 Access Control
- **Role-Based Access Control (RBAC)** enforced at the application layer. Four roles: `admin`, `teacher`, `office_staff`, `parent`. Additional `super_admin` role reserved for Schoolpilot internal staff.
- **Least privilege**: Teachers can only monitor students in groups they are assigned to.
- **Multi-Factor Authentication (MFA)** required for production AWS access where supported. In-app privileged/admin MFA is tracked as a SOC 2 remediation item and should not be represented as fully operating until deployed and evidenced.
- **Password requirements**: Minimum 8 characters; hashed with bcrypt (12 salt rounds); no plaintext storage.
- **Session management**: 7-day expiration; httpOnly + secure cookies; rolling renewal.

### 4.2 Personnel Security
- Background checks for all employees with access to production systems.
- Signed confidentiality agreement required before access to customer data.
- Access revoked within 24 hours of employee termination.
- Annual security awareness training for all personnel.

### 4.3 Vendor / Third-Party Management
Company policy requires annual review and data processing agreements for third-party service providers handling PII. The security officer keeps the dated, account-specific agreement and review evidence for each applicable service. The inventory includes paused providers relevant to historical data.

| Vendor | Purpose | Data Processed |
|--------|---------|----------------|
| **AWS (us-east-1)** | Hosting, database, storage | All customer data (SOC 2, ISO 27001, FERPA-aligned) |
| **Cloudflare (Realtime)** | Live delivery of a teacher's shared screen, only when Share my screen is turned on for a school | The live picture the teacher shares and device network addresses; no student names, emails, or identifiers are sent, and Schoolpilot records nothing |
| **SendGrid** | Transactional email | Recipient addresses and configured message content, which can include student identity, activity/safety summaries, page title/domain, or MailPilot sender/subject/snippet fields |
| **Stripe** | Payment processing | School billing info (PCI-DSS Level 1) |
| **Google Gemini API** | Browser model classification paused pending legal approval | Before the hold, certain ClassPilot page addresses and titles could be submitted. URLs and titles can contain personal information. |
| **Anthropic Claude** | External model processing paused pending legal approval | Previously eligible data depended on the enabled feature, including MailPilot, matched chat/poll text, staff assistant inputs, and teacher-initiated document or contact imports. Review historical requests and provider-held copies separately. |
| **Google OAuth / Workspace API** | Authentication, roster sync | Email, name, classroom rosters (verified for restricted scopes) |
| **Sentry** | Application error monitoring when enabled | Allowlisted diagnostics with user, arbitrary context, tags/extras, tokens, names, emails, and full sensitive URLs removed before transmission |

## 5. Technical Safeguards

### 5.1 Encryption
- **In transit**: TLS 1.2+ for all client-server communication. HSTS with `max-age=31536000` enforced via Helmet.
- **At rest**: AWS RDS PostgreSQL with encryption enabled; S3 buckets encrypted with SSE-S3; Redis TLS in transit.

### 5.2 Network Security
- Production ECS tasks in private VPC subnets; RDS not publicly accessible.
- CloudFront + ALB as only public ingress; WAF-style filtering via security groups.
- CORS allowlist enforced for API origins.
- CSRF tokens on state-changing requests.

### 5.3 Application Security
- Helmet.js security headers: CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy.
- Rate limiting on authentication endpoints to prevent brute-force.
- Parameterized queries via Drizzle ORM (no raw SQL injection risk).
- Dependency vulnerability scanning runs on every CI build. The production-dependency gate blocks high- and critical-severity findings unless an explicitly scoped, time-bound, evidence-backed disposition passes validation; the complete production and development dependency tree is scanned, with normalized findings and dependency counts retained for security review.
- Automated tests run on every pull request before merge.

### 5.4 Logging and Monitoring
- Application errors tracked via internal error monitor with email alerts to security@school-pilot.net.
- Audit log table records admin actions (user/role changes, school creation, license changes).
- CloudWatch logs retained for 30 days minimum.
- Failed authentication attempts rate-limited and alerted on spikes.

### 5.5 Development Practices
- All code changes peer-reviewed via pull request before production merge.
- Continuous integration runs TypeScript type-check, lint, and security audit.
- Separate environments: development, staging (where applicable), production.
- No production data used in development or testing.

## 6. Physical Safeguards

All infrastructure hosted in AWS data centers which maintain SOC 2 Type II, ISO 27001, and ISO 27017 certifications. Schoolpilot does not operate physical data centers.

## 7. Incident Response Plan

### 7.1 Detection and Reporting
Any employee, contractor, or external party who suspects a security incident must report it immediately to **security@school-pilot.net**.

### 7.2 Response Workflow
1. **Triage (0–4 hours)**: Security Officer assesses severity, scope, and potential data exposure.
2. **Containment (0–24 hours)**: Immediate actions to stop ongoing unauthorized access (key rotation, account lockout, etc.).
3. **Notification (within 72 hours of discovery)**: Affected schools notified via their designated data contact. Notification includes incident description, data types involved, estimated affected individuals, containment steps, and recommended protective actions.
4. **Investigation (30 days)**: Full root-cause analysis documented and shared with affected schools.
5. **Remediation**: Technical and process fixes implemented to prevent recurrence.
6. **Regulatory Reporting**: Schoolpilot cooperates with schools on FERPA and state-law notification obligations.

### 7.3 Severity Levels
| Level | Definition | Response |
|-------|-----------|----------|
| **Critical** | Confirmed PII exposure affecting 1+ students | Pager duty for Security Officer; 72-hour notification |
| **High** | Potential PII exposure, or confirmed exposure of non-PII credentials | Same-day triage; notify within 72 hours if PII confirmed |
| **Medium** | Vulnerability discovered with no confirmed exploitation | Remediate within 7 days |
| **Low** | Minor policy violation, no data impact | Remediate within 30 days |

## 8. Business Continuity and Disaster Recovery

- The production RDS instance reported encrypted storage and a 14-day automated-backup retention setting on November 25, 2026. Manual snapshots, exports, restored copies, object storage and external-provider retention require separate evidence.
- **RTO (Recovery Time Objective)**: 4 hours for critical services.
- **RPO (Recovery Point Objective)**: 24 hours (maximum data loss window).
- **DR testing**: Annual restore-from-backup test documented.

## 9. Data Retention and Destruction

| Data Type | Retention | Destruction Method |
|-----------|-----------|--------------------|
| Ordinary screen previews | 60–120 second Redis TTL | TTL expiration (Redis) |
| Safety/evidence screenshot content | School-configured period, default 30 days | Automated content purge; artifact review metadata may remain |
| Heartbeats / activity logs | Per school setting, default 30 days | Automated hourly purge check, near 30 minutes past the hour |
| Daily usage aggregates, including Monitored Browser Time rollups (classpilot_usage_rollups) | Per school activity setting, default 30 days | Automated hourly purge check with activity history. A day's aggregate is removed once its school-local date falls before the retention cutoff's date and is never recomputed from partly purged heartbeats; the Digital Usage API withholds any day that starts before the cutoff. See CLASSPILOT_DIGITAL_USAGE.md |
| PassPilot issuance rules (PASSPILOT_RULES_MODE) | PassPilot rule denial records are retained for 400 days; destination capacity, pass limits and encounter restrictions remain until an administrator deletes them or the agreed school-account destruction | Automated hourly purge of denial records older than 400 days, independent of the mode. Denials never store another student's identity. Include the rule tables and backups in verified destruction. See PASSPILOT_RULES.md |
| Account data | Retained during active contract | Access is disabled at termination; permanent-destruction scope and timing follow the executed agreement and verified operator evidence |
| My Desk private notebooks (included with ClassPilot; global operational control) | Each eligible staff author has a private workspace, automatically including future entitled schools. Notes, normalized photos and uploaded PDFs remain until deletion or agreed school-account destruction; abandoned saves/staged files expire after 24 hours | Durable object-deletion retries continue when access is disabled; verify database and S3 cleanup independently. See MYDESK_PRIVATE_NOTEBOOK.md and MYDESK_PRODUCTION_RELEASE.md; rollout/operating evidence is required before claiming this control is live |
| My Desk private seating charts (included; separate global operational control) | Author-owned class/roster snapshots and desk layouts remain until deletion or agreed school-account destruction; administrators cannot read another author's charts | Deletion scrubs chart content and retains an operational request tombstone; include rows and backups in verified permanent destruction. See MYDESK_PRIVATE_SEATING.md; no production-control claim before rollout evidence |
| My Desk AI paperwork imports (separate global operational control; teacher-started) | Uploads expire after 24 hours; review expires seven days after upload completion. Completion/cancellation/expiry scrubs drafts and queues source/temporary objects for deletion; approved private notes/crops follow notebook retention; deliberately saved discipline evidence follows school-record retention | Durable cleanup retains minimal retry/quota/promotion records and continues when availability or membership is revoked. Local deletion does not establish provider deletion; review actual account retention before activation. See MYDESK_AI_IMPORT.md; implementation tests are not operating or extraction-accuracy evidence |
| My Desk personal filing preferences and student history | School/author-scoped Grades/Classes view preferences remain until changed or verified account destruction; student history uses the author's existing notes and historical filing IDs | Defaults do not move notes. Current directory data requires current roster access; historical notes do not grant new student access. See MYDESK_PRIVATE_NOTEBOOK.md |
| Explicitly submitted school discipline records | School-owned snapshots, independently copied selected evidence, correction/withdrawal history and submitted staff labels remain under the executed agreement and verified school destruction process, including after source deletion or staff departure | No automatic expiry or erasure on withdrawal is claimed. Current official student assignments authorize teachers; active admin/school_admin roles authorize school-wide access and reasoned corrections/withdrawals. Authorship and legacy grants provide no bypass after access loss. Abandoned preparation expires after 24 hours with durable object cleanup. Include copies, versions, grants, tombstones and backups in agreed destruction. See SCHOOL_DISCIPLINE_RECORDS.md; tests do not establish a live operating control |
| Reviewed student contact profiles and history | School-owned reviewed fields and immutable earlier versions remain under the executed agreement; current official student assignments authorize teachers and active school admin roles authorize administrators | Keep parent-account and pickup authority separate. No automatic profile age expiry; include versions and backups in verified destruction. See STUDENT_INFORMATION.md |
| Student information AI source documents and drafts | Private author-owned uploads expire after 24 hours and review after seven days; completion/cancel/expiry removes source access and queues durable deletion | Approved contact fields/history remain; sources, previews and unapproved proposals do not become permanent student attachments. Cleanup runs when modes or membership are off. Actual provider retention requires separate review; local deletion is not provider deletion |
| Audit logs | Policy target: 2 years | Permanent destruction requires a verified operator process; no automated audit-log purge is currently represented as complete |

On contract termination, service access is disabled. Data return and the scope
and timing of permanent destruction follow the executed agreement and a verified
operator process. A soft-deleted account is not treated as evidence that every
linked record has been permanently destroyed.

## 10. Compliance

Schoolpilot aligns with:
- **FERPA** (Family Educational Rights and Privacy Act, 20 U.S.C. § 1232g) — operates as a "school official" with legitimate educational interest under direct school control
- **COPPA** (Children's Online Privacy Protection Act) — relies on school authorization/consent for the documented educational collection; there is no independent child signup or collection outside school direction
- **State data breach notification laws** in applicable jurisdictions
- **Student Data Privacy Consortium (SDPC)** model contract principles

## 11. Training

All personnel with access to customer data complete:
- Initial security and privacy training upon hire
- Annual refresher training
- Role-specific training (developers: secure coding; support: social engineering awareness)

## 12. Policy Review and Updates

This WISP is reviewed annually by the Security & Privacy Officer, and at any of the following trigger events:
- A material change in systems, data flows, or vendors
- A security incident of High or Critical severity
- A material change in applicable law or regulation
- Feedback from a customer audit or third-party certification assessment

Revision history is maintained in version control (Git).

---

## Contact

- **Security Incidents:** security@school-pilot.net
- **Privacy Inquiries:** privacy@school-pilot.net
- **General Support:** info@school-pilot.net

---

*This document is provided to customers and assessors upon request under NDA.*
