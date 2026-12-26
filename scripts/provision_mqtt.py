"""Host-side MQTT TLS and password provisioning. Never source .env or pass a password in argv."""
import argparse
import fcntl
import getpass
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BROKER = ROOT / "mosquitto"
CERTS = BROKER / "certs"
CONF = BROKER / "config"
DEVICE_ID = re.compile(r"[a-z0-9][a-z0-9-]{1,30}[a-z0-9]", re.ASCII)
CERT_FILES = ("ca.crt", "ca.key", "server.crt", "server.key")
DOCKER = ["docker", "compose", "--project-directory", str(ROOT)]


class ProvisionError(RuntimeError):
    pass


class SafeArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        # A legacy caller may accidentally supply a plaintext password as an
        # extra argument. Never echo parser input or the argument list.
        self.print_usage(sys.stderr)
        self.exit(2, "Invalid arguments; use --help. Never pass passwords on the command line.\n")


def run(args, *, data=None, error="Command failed", **kwargs):
    try:
        return subprocess.run(
            args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            check=True, cwd=ROOT, **kwargs
        ).stdout
    except (subprocess.SubprocessError, OSError):
        # Commands (including Compose errors) may contain secret values.
        raise ProvisionError(error) from None


def safe_file(path):
    if path.is_symlink() or not path.is_file():
        raise ProvisionError(f"Expected regular file: {path.relative_to(ROOT)}")


def safe_dir(path):
    if path.is_symlink() or not path.is_dir():
        raise ProvisionError(f"Expected regular directory: {path.relative_to(ROOT)}")


def mqtt_name(value):
    if not isinstance(value, str) or not value:
        raise ProvisionError("Set MQTT_HOST to the broker DNS name or IP address")
    try:
        ipaddress.ip_address(value)
        return "IP", value
    except ValueError:
        pass
    labels = value.split(".")
    if len(value) > 253 or not all(
        re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label, re.ASCII)
        for label in labels
    ):
        raise ProvisionError("MQTT_HOST must be a DNS name or literal IP, without URL or port")
    return "DNS", value


def check_password(value, label):
    if not isinstance(value, str) or not re.fullmatch(r"[ -~]{12,128}", value, re.ASCII):
        raise ProvisionError(f"{label} must be 12-128 printable ASCII characters")
    return value


def compose_settings():
    env = ROOT / ".env"
    safe_file(env)
    if stat.S_IMODE(env.stat().st_mode) & 0o077:
        raise ProvisionError("Protect .env first: chmod 600 .env")
    try:
        cfg = json.loads(run(DOCKER + ["config", "--format", "json"],
                             error="Compose config invalid; check .env required variables and syntax"))
        services = cfg["services"]
        broker = services["mosquitto"]
        env = broker["environment"]
        mongo = services["mongo"]["environment"]
        root_pw = check_password(mongo["MONGO_INITDB_ROOT_PASSWORD"], "MONGO_PASSWORD")
        app_pw = check_password(mongo["MONGO_APP_PASSWORD"], "MONGO_APP_PASSWORD")
        if root_pw == app_pw:
            raise ProvisionError("MONGO_APP_PASSWORD must differ from the root MONGO_PASSWORD")
        password = check_password(env["MQTT_PASSWORD"], "MQTT_PASSWORD")
        if password in (root_pw, app_pw):
            raise ProvisionError("Use distinct MQTT_PASSWORD and Mongo passwords")
        return broker["image"], mqtt_name(env["MQTT_HOST"]), password
    except (ValueError, TypeError, KeyError):
        raise ProvisionError("Compose settings missing or invalid") from None


def openssl(*args):
    return run(["openssl", *map(str, args)], error="OpenSSL TLS validation/generation failed")


def prepare_certs(host):
    """Create a whole TLS set only when absent; refuse partial sets and host mismatch."""
    kind, name = host
    if CERTS.exists() or CERTS.is_symlink():
        safe_dir(CERTS)
    else:
        CERTS.mkdir(mode=0o700)
    present = [(CERTS / name).exists() or (CERTS / name).is_symlink() for name in CERT_FILES]
    if any(present) and not all(present):
        raise ProvisionError("Partial TLS set: restore all four files from backup; no automatic overwrite")
    if not any(present):
        # All files remain private in a same-filesystem staging directory until signing succeeds.
        with tempfile.TemporaryDirectory(prefix=".tls-", dir=CERTS) as temp:
            t = Path(temp)
            openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650",
                    "-subj", "/CN=iot-ca", "-addext", "basicConstraints=critical,CA:TRUE",
                    "-addext", "keyUsage=critical,keyCertSign,cRLSign",
                    "-keyout", t / "ca.key", "-out", t / "ca.crt")
            openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=" + name,
                    "-keyout", t / "server.key", "-out", t / "server.csr")
            ext = t / "extensions"
            ext.write_text(
                f"subjectAltName={kind}:{name}\n"
                "basicConstraints=critical,CA:FALSE\n"
                "keyUsage=critical,digitalSignature,keyEncipherment\n"
                "extendedKeyUsage=serverAuth\n", encoding="ascii",
            )
            openssl("x509", "-req", "-in", t / "server.csr", "-CA", t / "ca.crt",
                    "-CAkey", t / "ca.key", "-CAcreateserial", "-days", "825",
                    "-extfile", ext, "-out", t / "server.crt")
            for name_ in CERT_FILES:
                p = t / name_
                p.chmod(0o600 if p.suffix == ".key" else 0o644)
                # link(2) refuses any existing destination; no accidental replacement.
                os.link(p, CERTS / name_)
    for name_ in CERT_FILES:
        safe_file(CERTS / name_)
    CERTS.chmod(0o700)
    (CERTS / "ca.key").chmod(0o600)
    (CERTS / "ca.crt").chmod(0o644)
    (CERTS / "server.crt").chmod(0o644)
    verify = "-verify_ip" if kind == "IP" else "-verify_hostname"
    openssl("verify", "-purpose", "sslserver", verify, name,
            "-CAfile", CERTS / "ca.crt", CERTS / "server.crt")
    openssl("x509", "-checkend", "604800", "-noout", "-in", CERTS / "server.crt")


# The helper gets only the config directory (no CA private key, no network),
# and passwords are supplied over stdin rather than Docker arguments/environment.
PASSWD_HELPER = r"""
set -eu
umask 077
cd /conf || exit 50
mode=$1
username=$2
if [ -L passwd ] || { [ -e passwd ] && [ ! -f passwd ]; }; then
  exit 51
fi
if [ -f passwd ]; then
  if [ "$mode" = init ]; then
    [ "$(grep -c '^backend:' passwd)" = 1 ] || exit 52
    chown 1883:1883 passwd && chmod 600 passwd || exit 53
    exit 0
  fi
  # Username is validated by the host and cannot contain regex wildcards.
  if grep -q "^$username:" passwd; then exit 3; fi
elif [ "$mode" != init ]; then
  exit 54
fi

# mosquitto_passwd's prompt mode manipulates terminal flags and may fail on a
# pipe. Its supported -U mode converts a plaintext password file into hashes.
# Use it only on a SINGLE new credential in private container tmpfs; never on
# the existing hash file. Neither password argv nor container logs are used.
scratch=$(mktemp -d /dev/shm/iot-passwd.XXXXXX) || exit 56
tmp=''
trap 'rm -rf "$scratch"; [ -z "$tmp" ] || rm -f "$tmp"' EXIT
IFS= read -r secret || exit 55
printf '%s:%s\n' "$username" "$secret" >"$scratch/new" || exit 56
mosquitto_passwd -H sha512-pbkdf2 -U "$scratch/new" >/dev/null 2>&1 || exit 57
# Some versions may fail to replace the file despite returning zero.
# Accept exactly a generated PBKDF2 hash record, never the input plaintext.
[ "$(wc -l <"$scratch/new" | tr -d '[:space:]')" = 1 ] || exit 58
IFS= read -r record <"$scratch/new" || exit 58
[ "$record" != "$username:$secret" ] || exit 58
unset secret
case "$record" in
  "$username:"'$7$'*) ;;
  *) exit 58 ;;
esac
# Passwords cannot be printed; only this verified hash is copied into config.
grep -Eq "^$username:"'\$7\$[0-9]+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$' "$scratch/new" || exit 58
tmp=$(mktemp /conf/.passwd.XXXXXX) || exit 59
if [ -f passwd ]; then
  cat passwd >"$tmp" || exit 59
  if [ -s passwd ] && [ "$(tail -c 1 passwd | od -An -tu1 | tr -d '[:space:]')" != 10 ]; then
    printf '\n' >>"$tmp" || exit 59
  fi
fi
cat "$scratch/new" >>"$tmp" || exit 59
chown 1883:1883 "$tmp" && chmod 600 "$tmp" || exit 59
# Broker watches the directory, not a single inode, so atomic replacement
# is visible on SIGHUP.
mv -f "$tmp" /conf/passwd || exit 59
tmp=''
"""


def docker_helper(image, phase, mounts, shell, *args, data=None):
    cmd = ["docker", "run", "--rm", "-i", "--network", "none", "--log-driver", "none",
           "--user", "0:0", "--entrypoint", "sh"]
    for host, target in mounts:
        cmd += ["--mount", f"type=bind,source={host},target={target}"]
    try:
        p = subprocess.run(cmd + [image, "-c", shell, "provision", *args],
                           input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           cwd=ROOT)
    except OSError:
        raise ProvisionError(f"{phase}: cannot start Docker helper") from None
    if p.returncode == 3 and phase == "Password file":
        raise ProvisionError("Device already exists; no password was changed")
    diagnostics = {
        41: "cannot set broker key ownership", 42: "cannot set broker key permissions",
        50: "cannot access config directory", 51: "unsafe password file",
        52: "expected existing backend credential missing/duplicated",
        53: "cannot protect existing credential permissions", 54: "password file missing; run init first",
        55: "credential input unavailable", 56: "cannot create private tmpfs scratch file",
        57: "mosquitto_passwd failed to hash a new credential", 58: "credential hash output validation failed",
        59: "cannot stage or atomically install password file",
        126: "container helper shell not executable", 127: "container helper shell missing",
    }
    if p.returncode:
        reason = diagnostics.get(p.returncode, "container failed")
        if p.returncode == 125:
            # Classify Docker CLI errors without displaying stdout/stderr, which
            # might contain secrets with an unexpected helper/image version.
            stderr = p.stderr.lower()
            if b"toomanyrequests" in stderr or b"rate limit" in stderr:
                reason = "image registry rate limited"
            elif b"pull access denied" in stderr or b"unauthorized" in stderr:
                reason = "image pull access denied"
            elif b"mount" in stderr or b"bind source" in stderr:
                reason = "Docker bind mount failed"
            elif b"permission denied" in stderr or b"docker daemon" in stderr:
                reason = "Docker daemon unavailable or permission denied"
            else:
                reason = "Docker failed to create/run the helper"
        raise ProvisionError(f"{phase}: {reason} (exit {p.returncode})")


def install_password(image, mode, username, password):
    safe_dir(CONF)
    passwd = CONF / "passwd"
    if passwd.is_symlink():
        raise ProvisionError("Password file is a symbolic link")
    # -U uses colon-separated, trim-aware plaintext parsing; reject
    # ambiguous NEW passwords but preserve already-created credentials.
    if mode != "init" or not passwd.exists():
        if ":" in password or password != password.strip():
            raise ProvisionError("New MQTT passwords must not contain colon or surrounding spaces")
    payload = (password + "\n").encode("ascii")
    docker_helper(image, "Password file", [(CONF, "/conf")], PASSWD_HELPER,
                  mode, username, data=payload)


def init(image, host, password):
    prepare_certs(host)
    # Single-file bind: CA private signing key is NEVER mounted into the helper/broker.
    docker_helper(image, "TLS broker key", [(CERTS / "server.key", "/key")],
                  "set -eu; chown 1883:1883 /key || exit 41; chmod 600 /key || exit 42")
    install_password(image, "init", "backend", password)
    print("MQTT TLS and backend credentials ready (existing material preserved).")


def add(image, username, password):
    if not run(DOCKER + ["ps", "--status", "running", "-q", "mosquitto"],
               error="Cannot check Mosquitto state").strip():
        raise ProvisionError("Start Mosquitto before adding devices")
    install_password(image, "add", username, password)
    try:
        run(DOCKER + ["kill", "--signal", "SIGHUP", "mosquitto"],
            error="Credential saved but broker reload failed. Retry: docker compose kill --signal SIGHUP mosquitto")
    except ProvisionError:
        raise
    print(f"Device {username} added; broker signaled to reload (no restart).")


def main():
    p = SafeArgumentParser(description=__doc__)
    cmds = p.add_subparsers(dest="mode", required=True)
    cmds.add_parser("init")
    add_parser = cmds.add_parser("add")
    add_parser.add_argument("device_id")
    add_parser.add_argument("--password-stdin", action="store_true",
                            help="read one password line from stdin, for automation")
    args = p.parse_args()
    try:
        if args.mode == "add":
            if not DEVICE_ID.fullmatch(args.device_id) or args.device_id == "backend":
                raise ProvisionError("Device ID must be 3-32 lowercase letters/digits/hyphens, starting and ending alphanumeric; backend reserved")
            if args.password_stdin:
                line = sys.stdin.readline(130)
                pwd = line.removesuffix("\n")
                if sys.stdin.read(1):
                    raise ProvisionError("Provide exactly one password line")
            elif sys.stdin.isatty():
                pwd = getpass.getpass("Device password: ")
                if pwd != getpass.getpass("Confirm device password: "):
                    raise ProvisionError("Passwords do not match")
            else:
                raise ProvisionError("Use --password-stdin for non-interactive provisioning")
            check_password(pwd, "Device password")
        safe_dir(BROKER)
        # Serialize both provisioning operations; O_NOFOLLOW refuses a planted symlink.
        fd = os.open(BROKER / ".provision.lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
        with os.fdopen(fd, "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            image, host, password = compose_settings()
            if args.mode == "init":
                init(image, host, password)
            else:
                if pwd == password:
                    raise ProvisionError("Device password must differ from backend password")
                add(image, args.device_id, pwd)
    except (ProvisionError, OSError) as err:
        # Avoid dumping subprocess arguments/output or environment, even on failures.
        msg = str(err) if isinstance(err, ProvisionError) else "Host provisioning I/O failed; check permissions"
        print("Provisioning refused: " + msg, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
