"""TravelWaste backend delivery: narrowly scoped AWS session and release checks."""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

REGION = "eu-south-1"
APPLICATION = "TravelWaste"
ENVIRONMENT = "TravelWaste-prod"
ENVIRONMENT_ID = "e-txg8dvx6mf"
SCALING_GROUP_NAME = "awseb-e-txg8dvx6mf-stack-AWSEBAutoScalingGroup-m4utus1nBxal"
SCALING_GROUP_ID = "30e74d8a-9261-48ff-a8c2-d7770bcff799"
HEALTH_ORIGIN = "https://d1twz79fzyu4lb.cloudfront.net"
PREFIX = "travelwaste-backend/releases/"
RUNTIME_PREFIX = f"resources/environments/{ENVIRONMENT_ID}/_runtime/_embedded_extensions/{APPLICATION}/"
SHARED_RUNTIME_PREFIX = f"resources/_runtime/_embedded_extensions/{APPLICATION}/"
RUNTIME_MANIFEST_PREFIX = f"resources/environments/{ENVIRONMENT_ID}/_runtime/versions/manifest_"
RUNTIME_VERSIONS_PREFIX = f"resources/environments/{ENVIRONMENT_ID}/_runtime/_versions/{APPLICATION}/tw-"
ROLE_PATTERN = r"arn:aws:iam::([0-9]{12}):role/TravelWaste-GitHub-Backend"
VERSION_PATTERN = r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}"
INSPECT_LABEL = "tw-710b9b100663-52082826126-1"
INSPECT_START = "2026-12-27T08:40:00Z"
INSPECT_END = "2026-12-27T08:46:00Z"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def account_from_role() -> str:
    match = re.fullmatch(ROLE_PATTERN, os.environ.get("ROLE_ARN", ""))
    require(match is not None, "Missing or invalid TravelWaste backend role ARN.")
    return match.group(1)


def artifact_bucket(account: str) -> str:
    return f"elasticbeanstalk-{REGION}-{account}"


def scaling_group_arn(account: str) -> str:
    return f"arn:aws:autoscaling:{REGION}:{account}:autoScalingGroup:{SCALING_GROUP_ID}:autoScalingGroupName/{SCALING_GROUP_NAME}"


def session_policy(account: str, mode: str) -> dict:
    require(mode in {"read", "prepare", "release", "inspect"}, "Unknown policy mode.")
    write = mode in {"prepare", "release"}
    base = f"arn:aws:elasticbeanstalk:{REGION}:{account}:"
    bucket = f"arn:aws:s3:::{artifact_bucket(account)}"
    region_check = {"StringEquals": {"aws:RequestedRegion": REGION}}
    # Release-only bucket metadata reads use a compact action pattern to fit STS.
    # The reviewed role grants only GetBucketLocation/GetBucketPolicy on this bucket.
    statements = [
        {"Effect": "Allow", "Action": ["elasticbeanstalk:DescribeEnvironments", "elasticbeanstalk:DescribeApplicationVersions"] + (["autoscaling:Describe*", "ec2:DescribeLaunchTemplate*"] if mode == "release" else []), "Resource": "*", "Condition": region_check},
        {"Effect": "Allow", "Action": ["s3:GetBucket*", "s3:ListBucket"] if mode == "release" else ["s3:GetBucketLocation", "s3:ListBucket"] if write else "s3:GetBucketLocation", "Resource": bucket},
    ]
    if not write:
        statements.append({"Effect": "Allow", "Action": "elasticbeanstalk:DescribeEvents", "Resource": [base + "application/" + APPLICATION, base + "environment/" + APPLICATION + "/" + ENVIRONMENT]})
    if mode == "inspect":
        statements.append({"Effect": "Allow", "Action": "s3:GetObject", "Resource": [bucket + "/" + PREFIX + INSPECT_LABEL + ".zip", bucket + "/" + RUNTIME_VERSIONS_PREFIX + INSPECT_LABEL.removeprefix("tw-")]})
    if mode == "prepare":
        statements.extend([
            {"Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject"], "Resource": bucket + "/" + PREFIX + "*"},
            {"Effect": "Allow", "Action": "s3:GetObjectAcl", "Resource": bucket + "/*"},
        ])
    if mode == "prepare":
        statements.append({"Effect": "Allow", "Action": "elasticbeanstalk:CreateApplicationVersion", "Resource": [base + "application/" + APPLICATION, base + "applicationversion/" + APPLICATION + "/tw-*"]})
    if mode == "release":
        statements.extend([
            # STS plaintext limit: group object reads by bucket, and writes by
            # four exact runtime prefixes. The role itself retains its reviewed
            # GetObject prefixes and ACL permissions (not on shared/manifests).
            # Preserve the exact deletion scope and prohibit source ZIP writes.
            {"Effect": "Allow", "Action": ["s3:GetObject", "s3:GetObjectAcl"], "Resource": bucket + "/*"},
            {"Effect": "Allow", "Action": ["s3:PutObject", "s3:PutObjectAcl"], "Resource": [bucket + "/" + RUNTIME_PREFIX + "*", bucket + "/" + SHARED_RUNTIME_PREFIX + "*"]},
            {"Effect": "Allow", "Action": ["s3:PutObject", "s3:PutObjectAcl", "s3:DeleteObject"], "Resource": [bucket + "/" + RUNTIME_VERSIONS_PREFIX + "*", bucket + "/" + RUNTIME_MANIFEST_PREFIX + "*"]},
            # Beanstalk requires temporary scaling suspension and resumption only
            # on the precise group observed in its deployment error.
            {"Effect": "Allow", "Action": ["autoscaling:SuspendProcesses", "autoscaling:ResumeProcesses"], "Resource": scaling_group_arn(account)},
            # Compact CloudFormation Describe/List reads to stay below STS 2048 characters.
            # The IAM role still grants only the explicitly approved read actions
            # and this session is restricted to the exact environment stack ARN.
            {"Effect": "Allow", "Action": ["cloudformation:GetTemplate", "cloudformation:Describe*", "cloudformation:List*"],
             "Resource": f"arn:aws:cloudformation:{REGION}:{account}:stack/awseb-{ENVIRONMENT_ID}-stack/*"},
            {"Effect": "Allow", "Action": "elasticbeanstalk:UpdateEnvironment", "Resource": base + "environment/" + APPLICATION + "/" + ENVIRONMENT,
             "Condition": {"ArnLike": {"elasticbeanstalk:FromApplicationVersion": base + "applicationversion/" + APPLICATION + "/tw-*"}}},
        ])
    return {"Version": "2012-10-17", "Statement": statements}


def write_policy(mode: str) -> None:
    require(mode in {"read", "prepare", "release", "inspect"}, "Unknown policy mode.")
    account = account_from_role()
    # The role's account is not a credential, but keep it out of public job logs.
    print(f"::add-mask::{account}", flush=True)
    policy = json.dumps(session_policy(account, mode), separators=(",", ":"))
    require(len(policy) <= 2048, "STS session policy exceeds its plaintext limit.")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.write(f"session_policy={policy}\n")


def aws(*args: str) -> dict:
    result = subprocess.run(["aws", "--region", REGION, "--no-cli-pager", "--output", "json", *args], check=True, stdout=subprocess.PIPE, text=True, timeout=100)
    return json.loads(result.stdout) if result.stdout.strip() else {}


def summary(text: str) -> None:
    print(text, flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
            output.write(text + "\n")


def get_environment() -> dict:
    envs = aws("elasticbeanstalk", "describe-environments", "--application-name", APPLICATION, "--environment-names", ENVIRONMENT).get("Environments", [])
    require(len(envs) == 1, "Expected one matching environment.")
    env = envs[0]
    require(env.get("EnvironmentName") == ENVIRONMENT and env.get("ApplicationName") == APPLICATION and env.get("EnvironmentId") == ENVIRONMENT_ID, "Production environment identity does not match; stop.")
    require(re.fullmatch(VERSION_PATTERN, env.get("VersionLabel", "")) is not None, "Missing or invalid environment version.")
    return env


def get_version(label: str) -> dict:
    require(re.fullmatch(VERSION_PATTERN, label) is not None, "Invalid version label.")
    versions = aws("elasticbeanstalk", "describe-application-versions", "--application-name", APPLICATION, "--version-labels", label).get("ApplicationVersions", [])
    require(len(versions) == 1 and versions[0].get("VersionLabel") == label and versions[0].get("ApplicationName") == APPLICATION, "Expected application version was not found.")
    return versions[0]


def check_health_endpoint(path: str) -> None:
    request = urllib.request.Request(HEALTH_ORIGIN + path, headers={"Accept": "application/json", "Cache-Control": "no-cache", "User-Agent": "TravelWaste-release-check"})
    with urllib.request.urlopen(request, timeout=12) as response:
        final = urllib.parse.urlsplit(response.geturl())
        expected = urllib.parse.urlsplit(HEALTH_ORIGIN)
        require(final.scheme == "https" and final.netloc == expected.netloc and final.path == path, "Health endpoint redirected unexpectedly.")
        require(response.status == 200 and response.headers.get_content_type() == "application/json", f"Unexpected response type or status from {path}.")
        data = json.loads(response.read(16384))
    require(isinstance(data, dict) and data.get("status") == "OK", f"Health check failed: {path}.")
    if path.endswith("/db"):
        require(data.get("database") == "connected", "Database check failed.")


def check_health() -> None:
    for path in ("/api/health", "/api/health/db"):
        check_health_endpoint(path)


def verify_event_access() -> None:
    events = aws("elasticbeanstalk", "describe-events", "--environment-id", ENVIRONMENT_ID, "--max-items", "10").get("Events", [])
    require(any(isinstance(event, dict) and event.get("EnvironmentName") == ENVIRONMENT for event in events), "No matching environment events returned; verify DescribeEvents access before release.")
    summary("Read-only Beanstalk event access verified for the target environment.")


def report_recent_events() -> None:
    account = account_from_role()
    require(aws("sts", "get-caller-identity").get("Account") == account, "AWS account does not match the repository role.")
    events = aws("elasticbeanstalk", "describe-events", "--environment-id", ENVIRONMENT_ID, "--severity", "WARN", "--max-items", "30").get("Events", [])
    summary("Recent Beanstalk warnings/errors (timestamps UTC; may include earlier attempts):")
    count = 0
    for event in events:
        if event.get("EnvironmentName") != ENVIRONMENT or event.get("Severity") not in {"WARN", "ERROR", "FATAL"}:
            continue
        msg = " ".join(str(event.get("Message", "")).split()).replace(account, "[account]")
        msg = re.sub(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b", "[redacted-access-key]", msg)
        msg = re.sub(r"(?i)(X-Amz-(?:Credential|Security-Token|Signature)=)[^&\s]+", r"\1[redacted]", msg)
        date = " ".join(str(event.get("EventDate", "")).split())[:40]
        summary(f"{date} | {event['Severity']} | {msg[:1200]}")
        count += 1
    summary(f"Read-only event diagnostics complete: {count} matching warnings/errors.")


def inspect_failed_release() -> None:
    account = account_from_role()
    require(aws("sts", "get-caller-identity").get("Account") == account, "AWS account does not match the repository role.")
    bucket = artifact_bucket(account)
    label = INSPECT_LABEL
    version = get_version(label)
    source = version.get("SourceBundle", {})
    expected_source = PREFIX + label + ".zip"
    require(source.get("S3Bucket") == bucket and source.get("S3Key") == expected_source, "Registered source does not match the inspected artifact.")
    summary(f"Inspected registered version: {label} | {version.get('Status') or 'standard ZIP'}.")
    # Existing permissions; all severities for only the failed release time window.
    events = aws("elasticbeanstalk", "describe-events", "--environment-id", ENVIRONMENT_ID, "--start-time", INSPECT_START, "--end-time", INSPECT_END, "--max-items", "100").get("Events", [])
    for event in events:
        if event.get("EnvironmentName") != ENVIRONMENT:
            continue
        msg = " ".join(str(event.get("Message", "")).split()).replace(account, "[account]")
        msg = re.sub(r"\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b", "[redacted-access-key]", msg)
        msg = re.sub(r"(?i)(X-Amz-(?:Credential|Security-Token|Signature)=)[^&\\s]+", r"\\1[redacted]", msg)
        summary(f"{event.get('EventDate')} | {event.get('Severity')} | {msg[:1200]}")
    summary("Exact failed-release storage metadata (no object body read):")
    for name, key in (("Source ZIP", expected_source), ("Generated runtime version", RUNTIME_VERSIONS_PREFIX + label.removeprefix("tw-"))):
        try:
            info = aws("s3api", "head-object", "--bucket", bucket, "--key", key, "--expected-bucket-owner", account)
            summary(f"{name}: present | size={info.get('ContentLength')} | encryption={info.get('ServerSideEncryption', 'not reported')}.")
        except subprocess.CalledProcessError:
            summary(f"{name}: metadata unavailable (object absent or inaccessible).")
    report_live_target()
    summary("Inspection complete: no mutation requested.")


def report_live_target() -> None:
    """Report live production version and each health endpoint without changing AWS."""
    account = account_from_role()
    require(aws("sts", "get-caller-identity").get("Account") == account, "AWS account does not match the repository role.")
    env = get_environment()
    summary(f"Observed production: {env['VersionLabel']} | {env.get('Status')} | {env.get('Health')} | {env.get('HealthStatus', 'not reported')}.")
    try:
        version = get_version(env['VersionLabel'])
        summary(f"Current application version registration: {version.get('Status') or 'standard ZIP (no preprocessing status)' }.")
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError):
        summary("Current application version registration could not be verified.")
    for path in ("/api/health", "/api/health/db"):
        try:
            check_health_endpoint(path)
            summary(path + ": OK")
        except urllib.error.HTTPError as error:
            summary(path + f": HTTP {error.code} (health failed)")
        except (RuntimeError, ValueError, OSError):
            summary(path + ": health verification failed (invalid response or connection error)")


def target_ready_for_release(env: dict) -> bool:
    return env.get("Status") == "Ready" and env.get("Health") == "Green"


def check_target() -> tuple[str, str, dict]:
    account = account_from_role()
    require(aws("sts", "get-caller-identity").get("Account") == account, "AWS account does not match the repository role.")
    env = get_environment()
    require(target_ready_for_release(env), "Production is not Ready/Green.")
    previous = get_version(env["VersionLabel"])
    source = previous.get("SourceBundle", {})
    require(source.get("S3Bucket") and source.get("S3Key"), "No source bundle is registered for the current version; inspect rollback availability.")
    bucket = artifact_bucket(account)
    location = aws("s3api", "get-bucket-location", "--bucket", bucket, "--expected-bucket-owner", account)
    require(location.get("LocationConstraint") == REGION, "Elastic Beanstalk storage bucket is not in the expected region.")
    check_health()
    summary(f"AWS account and environment verified: {ENVIRONMENT} | Ready | {env.get('Health')}.")
    summary("Existing version: " + env["VersionLabel"] + ". Source bundle registered; standard regional bucket verified.")
    summary("Public API and database health: OK.")
    return account, bucket, env


def automatic_release() -> bool:
    return os.environ.get("GITHUB_EVENT_NAME") == "push"


def check_release_gate() -> str:
    require(os.environ.get("GITHUB_REF") == "refs/heads/main", "Release must originate from main.")
    sha = os.environ.get("GITHUB_SHA", "")
    require(re.fullmatch(r"[0-9a-f]{40}", sha) is not None, "Invalid release commit.")
    if automatic_release():
        require(os.environ.get("AUTO_DEPLOY") == "true", "Automatic deployments are paused.")
        require(os.environ.get("GITHUB_RUN_ATTEMPT") == "1", "Do not automatically retry production deployments; review the live state first.")
    elif os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch":
        require(os.environ.get("RELEASE_ENABLED") == "true", "Manual production releases are disabled.")
        require(os.environ.get("RELEASE_REQUEST") == "deploy", "Manual run is verification only.")
        require(os.environ.get("CONFIRM_SHA") == sha, "Enter the full current main commit SHA to confirm the manual release.")
        require(os.environ.get("BACKUP_CONFIRMED") == "true", "Confirm a current database backup before the manual release.")
    else:
        raise RuntimeError("Unexpected release event.")
    return sha


def automatic_path_allowed(path: str) -> bool:
    # Default deny for migration, dependency, infrastructure and unknown paths.
    if path.startswith(("src/scripts/", "src/config/")):
        return False
    return path.startswith(("src/", "docs/", ".github/", "tests/", "test/")) or path in {"README.md", ".gitignore"}


def verify_automatic_source(prior: str, sha: str, account: str) -> None:
    """Compare against the actually deployed source, not a possibly skipped push."""
    version = get_version(prior)
    description = re.fullmatch(r"GitHub commit ([0-9a-f]{40})", version.get("Description") or "")
    require(description is not None, "Live source commit is not known; use a reviewed manual release.")
    old_sha = description.group(1)
    require(re.fullmatch(r"tw-" + old_sha[:12] + r"-[0-9]+-[0-9]+", prior) is not None, "Live version label does not match its commit.")
    source = version.get("SourceBundle", {})
    require(source.get("S3Bucket") == artifact_bucket(account) and source.get("S3Key") == PREFIX + prior + ".zip", "Live source bundle is not a known GitHub release.")
    def git(*args: str) -> str:
        return subprocess.run(["git", *args], check=True, capture_output=True, text=True, timeout=60).stdout
    require(git("rev-parse", "HEAD").strip() == sha, "Checkout does not match the intended commit.")
    try:
        git("merge-base", "--is-ancestor", old_sha, sha)
    except subprocess.CalledProcessError:
        raise RuntimeError("Running commit is not an ancestor of this release; do not deploy an older or unrelated commit.") from None
    changed = git("diff", "--name-only", "--no-renames", "-z", old_sha, sha, "--").split("\0")
    restricted = sorted(path for path in changed if path and not automatic_path_allowed(path))
    require(not restricted, "Manual release required for deployment-sensitive changes: " + ", ".join(restricted))
    summary("Automatic release: verified genealogy and no pending migration, dependency or infrastructure changes since the live commit.")


def check_bundle(bundle: Path, automatic: bool | None = None) -> None:
    if automatic is None:
        automatic = os.environ.get("GITHUB_EVENT_NAME") in {"push", "pull_request"}
    require(bundle.is_file() and 0 < bundle.stat().st_size <= 500 * 1024 * 1024, "Missing or oversized release bundle.")
    expected = bundle.with_suffix(".sha256").read_text(encoding="utf-8").strip()
    with bundle.open("rb") as file:
        actual = hashlib.file_digest(file, "sha256").hexdigest()
    require(expected == actual, "Release bundle digest mismatch.")
    with zipfile.ZipFile(bundle) as archive:
        names = set(archive.namelist())
        required = {"package.json", "package-lock.json", "dist/server.js", "certs/global-bundle.pem"}
        if not automatic:
            required |= {"dist/scripts/runMigration.js", ".platform/hooks/predeploy/01_run_migration.sh"}
        require(required <= names and archive.testzip() is None, "Incomplete or invalid release ZIP.")
        if automatic:
            forbidden = ("sql/", "dist/scripts/", ".platform/hooks/", ".platform/confighooks/")
            require(not any(name.startswith(forbidden) and not name.endswith("/") for name in names), "Automatic ZIP must not contain SQL, migration runners or executable platform hooks.")
        for name in names:
            path = Path(name)
            require(not path.is_absolute() and ".." not in path.parts and path.parts[0] in {"package.json", "package-lock.json", "dist", "sql", "certs", ".platform"}, "Unexpected release ZIP member.")


def verify_uploaded_bundle(bundle: Path, account: str, bucket: str, key: str) -> None:
    # Verify the stored bytes, not just the successful PutObject response.
    with tempfile.TemporaryDirectory() as directory:
        retrieved = Path(directory) / "retrieved.zip"
        aws("s3api", "get-object", "--bucket", bucket, "--key", key, "--expected-bucket-owner", account, str(retrieved))
        require(retrieved.is_file() and retrieved.stat().st_size == bundle.stat().st_size, "Uploaded bundle size mismatch.")
        with retrieved.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        with bundle.open("rb") as file:
            expected = hashlib.file_digest(file, "sha256").hexdigest()
        require(digest == expected, "Uploaded source bundle SHA-256 mismatch; no environment update.")
    summary("Stored S3 source bundle verified byte-for-byte (SHA-256).")


def verify_registered_version(label: str, bucket: str, key: str) -> None:
    version = get_version(label)
    source = version.get("SourceBundle", {})
    require(source.get("S3Bucket") == bucket and source.get("S3Key") == key, "Registered version points to an unexpected ZIP.")
    status = str(version.get("Status") or "").upper()
    require(status in {"", "UNPROCESSED", "PROCESSED"}, f"Unexpected application version status: {status}.")
    # Standard S3-backed ZIP version: no env.yaml or .ebextensions accepted
    # by check_bundle. Beanstalk performs platform validation during deploy.
    summary("Registered standard ZIP version verified; platform validation occurs during deployment.")


def wait_for_deployment(label: str) -> None:
    healthy = 0
    ready_other = 0
    last = None
    for _ in range(45):
        env = get_environment()
        state = (env.get("VersionLabel"), env.get("Status"), env.get("Health"), env.get("HealthStatus"))
        if state != last:
            summary(f"Deployment observation: {state[0]} | {state[1]} | {state[2]} | {state[3]}.")
            last = state
        if env.get("Status") == "Ready" and env.get("VersionLabel") != label:
            ready_other += 1
        else:
            ready_other = 0
        if env.get("Status") == "Ready" and env.get("Health") == "Green" and env.get("VersionLabel") == label:
            try:
                check_health()
                healthy += 1
                if healthy >= 2:
                    return
            except (RuntimeError, ValueError, OSError):
                healthy = 0
        else:
            healthy = 0
        if ready_other >= 10:
            # After an accepted update, a persistently Ready non-target version
            # is not success. Stop monitoring rather than auto-retry or roll back.
            summary("Target version not observed after 10 consecutive Ready checks.")
            break
        time.sleep(15)
    try:
        report_live_target()
    except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError):
        summary("Post-update live diagnosis incomplete; inspect the environment.")
    raise RuntimeError("New version did not become healthy. Inspect Elastic Beanstalk events and the database before restoring a previous version.")

def release_label(sha: str) -> str:
    run, attempt = os.environ.get("GITHUB_RUN_ID", ""), os.environ.get("GITHUB_RUN_ATTEMPT", "")
    require(run.isdecimal() and attempt.isdecimal(), "Invalid GitHub run identity.")
    return f"tw-{sha[:12]}-{run}-{attempt}"


def prepare(bundle: Path) -> str:
    sha = check_release_gate()
    check_bundle(bundle)
    account, bucket, old = check_target()
    prior = old["VersionLabel"]
    if automatic_release():
        verify_automatic_source(prior, sha, account)
    else:
        require(os.environ.get("EXPECTED_VERSION") == prior, "Current production version changed or was not confirmed.")
    label = release_label(sha)
    key = PREFIX + label + ".zip"
    summary(f"Previous version (code rollback candidate): {prior}")
    summary(f"Proposed application version: {label} | commit: {sha}")
    aws("s3api", "put-object", "--bucket", bucket, "--key", key, "--body", str(bundle), "--expected-bucket-owner", account, "--if-none-match", "*", "--checksum-algorithm", "SHA256")
    verify_uploaded_bundle(bundle, account, bucket, key)
    aws("elasticbeanstalk", "create-application-version", "--application-name", APPLICATION, "--version-label", label, "--description", "GitHub commit " + sha, "--source-bundle", f"S3Bucket={bucket},S3Key={key}", "--no-process")
    verify_registered_version(label, bucket, key)
    return prior


def suspended_scaling_processes(account: str) -> frozenset[str]:
    groups = aws("autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", SCALING_GROUP_NAME).get("AutoScalingGroups", [])
    require(len(groups) == 1 and groups[0].get("AutoScalingGroupARN") == scaling_group_arn(account), "Expected Auto Scaling group identity not found; stop.")
    return frozenset(item["ProcessName"] for item in groups[0].get("SuspendedProcesses", []))


def verify_scaling_after_failure(account: str, before: frozenset[str]) -> None:
    try:
        after = suspended_scaling_processes(account)
        if after == before:
            summary("Auto Scaling suspension state unchanged after failed deployment.")
        else:
            summary("WARNING: Auto Scaling suspension state changed; inspect the group. No direct resume/suspend was attempted.")
    except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError):
        summary("Auto Scaling state verification incomplete; inspect the group before retrying.")


def publish(bundle: Path, prior: str) -> None:
    sha = check_release_gate()
    check_bundle(bundle)
    require(re.fullmatch(VERSION_PATTERN, prior) is not None, "Invalid prepared previous version.")
    account, bucket, env = check_target()
    require(env["VersionLabel"] == prior, "Production changed after preparing the bundle; no environment update performed.")
    if automatic_release():
        verify_automatic_source(prior, sha, account)
    else:
        require(os.environ.get("EXPECTED_VERSION") == prior, "Current production version changed or was not confirmed.")
    label = release_label(sha)
    key = PREFIX + label + ".zip"
    # Revalidate uploaded bytes and version under separate update-only credentials.
    verify_uploaded_bundle(bundle, account, bucket, key)
    verify_registered_version(label, bucket, key)
    # Guard against a concurrent manual deployment outside GitHub Actions.
    current = get_environment()
    require(target_ready_for_release(current) and current.get("VersionLabel") == prior, "Production changed during upload; no environment update performed.")
    check_health()
    scaling_before = suspended_scaling_processes(account)
    summary("Verified Auto Scaling group and recorded its pre-deploy suspension state.")
    try:
        accepted = aws("elasticbeanstalk", "update-environment", "--environment-id", ENVIRONMENT_ID, "--version-label", label)
        summary(f"UpdateEnvironment accepted; reported status: {accepted.get('Status', 'not reported')}.")
    except subprocess.CalledProcessError:
        # Never roll back automatically after an API error. Inspect the live target.
        try:
            observed = get_environment()
            summary(f"After rejected update: {observed['VersionLabel']} | {observed.get('Status')} | {observed.get('Health')}.")
            if observed["VersionLabel"] == prior and observed.get("Status") == "Ready":
                check_health()
                summary("Previous version remains current; API and DB OK after rejected update.")
        except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError):
            summary("Post-failure verification incomplete; inspect the environment before retrying.")
        verify_scaling_after_failure(account, scaling_before)
        raise
    try:
        wait_for_deployment(label)
    except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError):
        verify_scaling_after_failure(account, scaling_before)
        raise
    require(suspended_scaling_processes(account) == scaling_before, "Auto Scaling suspension state changed during deployment; inspect the group before a new release.")
    summary("Auto Scaling suspension state unchanged after deployment.")
    summary(f"Published {label}; Elastic Beanstalk Ready/Green and both public health endpoints verified twice.")
    summary("No database rollback was performed. Previous version remains registered; restore it only after checking migration compatibility and backup.")


if __name__ == "__main__":
    try:
        mode = sys.argv[1]
        if mode == "policy":
            write_policy(sys.argv[2])
        elif mode == "verify":
            report_live_target()
            verify_event_access()
            check_target()
            summary("Read-only verification complete; no AWS resources were changed.")
        elif mode == "events":
            report_recent_events()
            report_live_target()
        elif mode == "inspect":
            inspect_failed_release()
        elif mode == "prepare":
            prior = prepare(Path(sys.argv[2]))
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write(f"previous_version={prior}\n")
        elif mode == "publish":
            publish(Path(sys.argv[2]), os.environ.get("PREPARED_PREVIOUS_VERSION", ""))
        else:
            raise RuntimeError("Unknown delivery operation.")
    except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        print(f"::error::{error}", file=sys.stderr)
        sys.exit(1)
