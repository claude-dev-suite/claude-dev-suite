# PAM Login Security

> Reference for the `infrastructure/server-hardening` skill — loaded on demand from SKILL.md.

## PAM Login Security

### Account Lockout After Failed Attempts

```bash
sudo apt install -y libpam-faillock
```

`/etc/security/faillock.conf`:
```ini
# Lock account after 5 failed attempts
deny = 5

# Unlock after 15 minutes (900 seconds)
unlock_time = 900

# Count failures for this many seconds
fail_interval = 900

# Also lock root account
even_deny_root = true

# Ignore users with UID below this (system accounts)
admin_group = wheel
```

Add to `/etc/pam.d/common-auth` (before `pam_unix.so`):
```
auth    required    pam_faillock.so preauth silent
auth    [success=1 default=bad]  pam_unix.so
auth    [default=die]   pam_faillock.so authfail
auth    sufficient  pam_faillock.so authsucc
```

Manage locked accounts:
```bash
# Check failed attempts for a user
faillock --user alice

# Reset (unlock) a user
faillock --user alice --reset
```

### Password Quality: pam_pwquality

```bash
sudo apt install -y libpam-pwquality
```

`/etc/security/pwquality.conf`:
```ini
minlen = 14
dcredit = -1      # Require at least 1 digit
ucredit = -1      # Require at least 1 uppercase
lcredit = -1      # Require at least 1 lowercase
ocredit = -1      # Require at least 1 special character
maxrepeat = 3     # Maximum 3 consecutive identical characters
gecoscheck = 1    # Disallow words from GECOS field (user info)
badwords = company myapp admin root
```
