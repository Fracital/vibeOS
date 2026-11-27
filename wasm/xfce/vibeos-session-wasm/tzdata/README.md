# IANA time zone database

Opt-in guest system time zone data. IANA tzdb 2026f, public domain.
Source: https://www.iana.org/time-zones (the distribution's compact
`tzdata.zi`, copied from Debian tzdata installed on the integration
builder). The source file includes the upstream public-domain notice.
No machine-local zone or user data is included.

Regenerate with `PATH=/usr/sbin:$PATH python3 generate.py` using zic 2.41
(Debian glibc 2.41-12+deb13u5). The generator compiles the pinned input
with `-b fat`, preserves IANA aliases, and deduplicates equal TZif bytes.
The checked-in result keeps the normal build independent of host tzdata
and zic. Only the explicitly enabled guest-local-time path fetches it;
the frozen default does not load or mount any zoneinfo.
