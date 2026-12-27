import hashlib
import json
import os
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import backend_release as release

ACCOUNT = "123456789012"  # Test fixture only.
SHA = "a" * 40
ROLE = f"arn:aws:iam::{ACCOUNT}:role/TravelWaste-GitHub-Backend"
OLD = {"EnvironmentName": release.ENVIRONMENT, "ApplicationName": release.APPLICATION, "EnvironmentId": release.ENVIRONMENT_ID, "Status": "Ready", "Health": "Green", "VersionLabel": "TravelWaste-version-8"}
GATE = {"ROLE_ARN": ROLE, "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": SHA, "GITHUB_EVENT_NAME": "workflow_dispatch", "RELEASE_ENABLED": "true", "RELEASE_REQUEST": "deploy", "CONFIRM_SHA": SHA, "EXPECTED_VERSION": OLD["VersionLabel"], "BACKUP_CONFIRMED": "true", "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "1"}


class ReleaseTests(unittest.TestCase):
    def test_read_policy_has_no_write(self):
        data = release.session_policy(ACCOUNT, "read")
        actions = {action for stmt in data["Statement"] for action in ([stmt["Action"]] if isinstance(stmt["Action"], str) else stmt["Action"])}
        self.assertEqual(actions, {"elasticbeanstalk:DescribeEnvironments", "elasticbeanstalk:DescribeApplicationVersions", "elasticbeanstalk:DescribeEvents", "s3:GetBucketLocation"})

    def test_release_policy_is_scoped(self):
        data = release.session_policy(ACCOUNT, "release")
        self.assertLessEqual(len(json.dumps(data, separators=(",", ":"))), 2048)
        updates = [s for s in data["Statement"] if s["Action"] == "elasticbeanstalk:UpdateEnvironment"]
        self.assertEqual(len(updates), 1)
        self.assertTrue(updates[0]["Resource"].endswith("environment/TravelWaste/TravelWaste-prod"))
        self.assertTrue(updates[0]["Condition"]["ArnLike"]["elasticbeanstalk:FromApplicationVersion"].endswith("/tw-*"))
        self.assertNotIn("AdministratorAccess", json.dumps(data))
        self.assertNotIn("elasticbeanstalk:CreateApplicationVersion", json.dumps(data))

    def test_runtime_access_is_release_only_and_exactly_scoped(self):
        bucket = f"arn:aws:s3:::elasticbeanstalk-eu-south-1-{ACCOUNT}"
        runtime = bucket + "/resources/environments/e-txg8dvx6mf/_runtime/_embedded_extensions/TravelWaste/*"
        runtime_versions = bucket + "/resources/environments/e-txg8dvx6mf/_runtime/_versions/TravelWaste/tw-*"
        shared = bucket + "/resources/_runtime/_embedded_extensions/TravelWaste/*"
        manifests = bucket + "/resources/environments/e-txg8dvx6mf/_runtime/versions/manifest_*"
        read = release.session_policy(ACCOUNT, "read")["Statement"]
        write = release.session_policy(ACCOUNT, "release")["Statement"]
        self.assertNotIn(runtime, json.dumps(read))
        self.assertNotIn(runtime_versions, json.dumps(read))
        self.assertNotIn(shared, json.dumps(read))
        self.assertNotIn(manifests, json.dumps(read))
        self.assertNotIn(manifests, json.dumps(release.session_policy(ACCOUNT, "prepare")))
        self.assertNotIn(manifests, json.dumps(release.session_policy(ACCOUNT, "inspect")))
        self.assertNotIn(shared, json.dumps(release.session_policy(ACCOUNT, "prepare")))
        self.assertEqual([s for s in write if shared in s["Resource"] and "s3:PutObject" in s["Action"]], [{"Effect": "Allow", "Action": ["s3:PutObject", "s3:PutObjectAcl"], "Resource": [runtime, shared]}])
        self.assertEqual([s for s in write if "s3:PutObjectAcl" in ([s["Action"]] if isinstance(s["Action"], str) else s["Action"])], [{"Effect": "Allow", "Action": ["s3:PutObject", "s3:PutObjectAcl"], "Resource": [runtime, shared]}, {"Effect": "Allow", "Action": ["s3:PutObject", "s3:PutObjectAcl", "s3:DeleteObject"], "Resource": [runtime_versions, manifests]}])
        self.assertEqual([s for s in write if s["Resource"] == bucket], [{"Effect": "Allow", "Action": ["s3:GetBucket*", "s3:ListBucket"], "Resource": bucket}])
        self.assertNotIn("s3:ListBucket", json.dumps(read))
        self.assertNotIn("s3:GetBucket*", json.dumps(read))
        self.assertNotIn("s3:GetBucket*", json.dumps(release.session_policy(ACCOUNT, "prepare")))
        self.assertNotIn("s3:GetBucketPolicy", json.dumps(read))
        self.assertNotIn("s3:GetBucketPolicy", json.dumps(release.session_policy(ACCOUNT, "prepare")))
        self.assertNotIn("s3:PutBucketPolicy", json.dumps(write))
        self.assertNotIn("s3:PutObjectAcl", json.dumps(read))
        self.assertEqual([s for s in write if "s3:DeleteObject" in ([s["Action"]] if isinstance(s["Action"], str) else s["Action"])], [{"Effect": "Allow", "Action": ["s3:PutObject", "s3:PutObjectAcl", "s3:DeleteObject"], "Resource": [runtime_versions, manifests]}])
        self.assertNotIn("s3:DeleteObject", json.dumps(read))
        writable = {resource for s in write if "s3:PutObject" in ([s["Action"]] if isinstance(s["Action"], str) else s["Action"]) for resource in ([s["Resource"]] if isinstance(s["Resource"], str) else s["Resource"])}
        self.assertEqual(writable, {runtime, runtime_versions, shared, manifests})

    def test_bucket_acl_read_and_regional_autoscaling_are_exactly_scoped(self):
        bucket = f"arn:aws:s3:::elasticbeanstalk-eu-south-1-{ACCOUNT}"
        prefix = bucket + "/travelwaste-backend/releases/*"
        read = release.session_policy(ACCOUNT, "read")["Statement"]
        write = release.session_policy(ACCOUNT, "release")["Statement"]
        self.assertNotIn("s3:GetObjectAcl", json.dumps(read))
        self.assertNotIn("autoscaling:", json.dumps(read))
        self.assertEqual([s for s in write if s["Resource"] == bucket + "/*"], [{"Effect": "Allow", "Action": ["s3:GetObject", "s3:GetObjectAcl"], "Resource": bucket + "/*"}])
        self.assertFalse(any(prefix in s["Resource"] for s in write))
        self.assertEqual([s for s in write if "autoscaling:Describe*" in s["Action"]], [{"Effect": "Allow", "Action": ["elasticbeanstalk:DescribeEnvironments", "elasticbeanstalk:DescribeApplicationVersions", "autoscaling:Describe*", "ec2:DescribeLaunchTemplate*"], "Resource": "*", "Condition": {"StringEquals": {"aws:RequestedRegion": "eu-south-1"}}}])
        group_arn = f"arn:aws:autoscaling:eu-south-1:{ACCOUNT}:autoScalingGroup:30e74d8a-9261-48ff-a8c2-d7770bcff799:autoScalingGroupName/awseb-e-txg8dvx6mf-stack-AWSEBAutoScalingGroup-m4utus1nBxal"
        self.assertEqual([s for s in write if "autoscaling:SuspendProcesses" in s["Action"]], [{"Effect": "Allow", "Action": ["autoscaling:SuspendProcesses", "autoscaling:ResumeProcesses"], "Resource": group_arn}])
        for mode in ("read", "prepare", "inspect"):
            self.assertNotIn("autoscaling:SuspendProcesses", json.dumps(release.session_policy(ACCOUNT, mode)))
            self.assertNotIn("autoscaling:ResumeProcesses", json.dumps(release.session_policy(ACCOUNT, mode)))
            self.assertNotIn("ec2:DescribeLaunchTemplate", json.dumps(release.session_policy(ACCOUNT, mode)))

    def test_inspection_is_read_only_on_exact_failed_release_objects(self):
        bucket = f"arn:aws:s3:::elasticbeanstalk-eu-south-1-{ACCOUNT}"
        label = release.INSPECT_LABEL
        data = release.session_policy(ACCOUNT, "inspect")
        self.assertLessEqual(len(json.dumps(data, separators=(",", ":"))), 2048)
        self.assertEqual([s for s in data["Statement"] if s["Action"] == "s3:GetObject"], [{"Effect": "Allow", "Action": "s3:GetObject", "Resource": [bucket + "/travelwaste-backend/releases/" + label + ".zip", bucket + "/resources/environments/e-txg8dvx6mf/_runtime/_versions/TravelWaste/" + label]}])
        self.assertNotIn("s3:PutObject", json.dumps(data))
        self.assertNotIn("s3:DeleteObject", json.dumps(data))
        self.assertNotIn("elasticbeanstalk:UpdateEnvironment", json.dumps(data))
        self.assertNotIn("elasticbeanstalk:CreateApplicationVersion", json.dumps(data))

    def test_inspection_reads_only_expected_objects_and_window(self):
        bucket = release.artifact_bucket(ACCOUNT)
        label = release.INSPECT_LABEL
        source_key = release.PREFIX + label + ".zip"
        version = {"SourceBundle": {"S3Bucket": bucket, "S3Key": source_key}, "Status": "Unprocessed"}
        events = {"Events": [{"EnvironmentName": release.ENVIRONMENT, "Severity": "INFO", "EventDate": "2026-12-27T08:41:58Z", "Message": "Environment update is starting."}]}
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "get_version", return_value=version), patch.object(release, "report_live_target") as report, patch.object(release, "summary") as summary, patch.object(release, "aws", side_effect=[{"Account": ACCOUNT}, events, {"ContentLength": 100, "ServerSideEncryption": "AES256"}, subprocess.CalledProcessError(254, "head-object")]) as aws:
            release.inspect_failed_release()
        calls = [call.args for call in aws.call_args_list]
        self.assertEqual([x[:2] for x in calls], [("sts", "get-caller-identity"), ("elasticbeanstalk", "describe-events"), ("s3api", "head-object"), ("s3api", "head-object")])
        self.assertIn(release.INSPECT_START, calls[1])
        self.assertIn(source_key, calls[2])
        self.assertIn(release.RUNTIME_VERSIONS_PREFIX + label.removeprefix("tw-"), calls[3])
        summary.assert_any_call("Source ZIP: present | size=100 | encryption=AES256.")
        summary.assert_any_call("Generated runtime version: metadata unavailable (object absent or inaccessible).")
        report.assert_called_once()

    def test_preparation_scope_cannot_modify_environment_or_runtime(self):
        data = release.session_policy(ACCOUNT, "prepare")
        policy = json.dumps(data, separators=(",", ":"))
        self.assertLessEqual(len(policy), 2048)
        self.assertLessEqual(len(json.dumps(release.session_policy(ACCOUNT, "read"), separators=(",", ":"))), 2048)
        self.assertIn("elasticbeanstalk:CreateApplicationVersion", policy)
        self.assertNotIn("elasticbeanstalk:UpdateEnvironment", policy)
        self.assertNotIn("s3:DeleteObject", policy)
        self.assertNotIn("_runtime/", policy)
        self.assertNotIn("cloudformation:", policy)
        self.assertNotIn("autoscaling:", policy)

    def test_events_are_scoped_read_only_and_absent_from_release_session(self):
        base = f"arn:aws:elasticbeanstalk:eu-south-1:{ACCOUNT}:"
        read = release.session_policy(ACCOUNT, "read")["Statement"]
        write = release.session_policy(ACCOUNT, "release")["Statement"]
        self.assertEqual([s for s in read if s["Action"] == "elasticbeanstalk:DescribeEvents"], [{"Effect": "Allow", "Action": "elasticbeanstalk:DescribeEvents", "Resource": [base + "application/TravelWaste", base + "environment/TravelWaste/TravelWaste-prod"]}])
        self.assertNotIn("elasticbeanstalk:DescribeEvents", json.dumps(write))

    def test_event_access_requires_matching_environment(self):
        with patch.object(release, "aws", return_value={"Events": [{"EnvironmentName": "other"}]}), self.assertRaises(RuntimeError):
            release.verify_event_access()
        with patch.object(release, "aws", return_value={"Events": [{"EnvironmentName": release.ENVIRONMENT}]}), patch.object(release, "summary") as summary:
            release.verify_event_access()
        summary.assert_any_call("Read-only Beanstalk event access verified for the target environment.")

    def test_event_diagnostics_filter_to_target_and_redact_account(self):
        events = [{"EnvironmentName": release.ENVIRONMENT, "Severity": "ERROR", "EventDate": "2026-12-24T15:00:00Z", "Message": f"Denied for {ACCOUNT}."}, {"EnvironmentName": "other", "Severity": "ERROR", "Message": "unrelated"}]
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "aws", side_effect=[{"Account": ACCOUNT}, {"Events": events}]), patch.object(release, "summary") as summary:
            release.report_recent_events()
        summary.assert_any_call("2026-12-24T15:00:00Z | ERROR | Denied for [account].")
        summary.assert_any_call("Read-only event diagnostics complete: 1 matching warnings/errors.")

    def test_stack_access_is_release_only_and_read_only(self):
        stack = f"arn:aws:cloudformation:eu-south-1:{ACCOUNT}:stack/awseb-e-txg8dvx6mf-stack/*"
        expected = ["cloudformation:GetTemplate", "cloudformation:Describe*", "cloudformation:List*"]
        read = release.session_policy(ACCOUNT, "read")["Statement"]
        write = release.session_policy(ACCOUNT, "release")["Statement"]
        self.assertNotIn("cloudformation:", json.dumps(read))
        self.assertEqual([s for s in write if "cloudformation:" in json.dumps(s["Action"])], [{"Effect": "Allow", "Action": expected, "Resource": stack}])

    def test_live_report_checks_both_endpoints_even_when_environment_unhealthy(self):
        env = dict(OLD, VersionLabel="tw-proposed", Status="Ready", Health="Yellow", HealthStatus="Warning")
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "aws", return_value={"Account": ACCOUNT}) as aws, patch.object(release, "get_environment", return_value=env), patch.object(release, "get_version", return_value={"Status": "Unprocessed"}), patch.object(release, "check_health_endpoint", side_effect=[RuntimeError("test failure"), None]) as health, patch.object(release, "summary") as summary:
            release.report_live_target()
        aws.assert_called_once_with("sts", "get-caller-identity")
        self.assertEqual(health.call_count, 2)
        summary.assert_any_call("Observed production: tw-proposed | Ready | Yellow | Warning.")
        summary.assert_any_call("/api/health: health verification failed (invalid response or connection error)")
        summary.assert_any_call("/api/health/db: OK")

    def test_wrong_role_is_rejected(self):
        with patch.dict(os.environ, {"ROLE_ARN": "wrong"}, clear=True), self.assertRaises(RuntimeError):
            release.account_from_role()

    def test_manual_gate_requires_all_confirmations(self):
        with patch.dict(os.environ, GATE, clear=True):
            self.assertEqual(release.check_release_gate(), SHA)
        for name in ("GITHUB_REF", "RELEASE_ENABLED", "RELEASE_REQUEST", "CONFIRM_SHA", "BACKUP_CONFIRMED"):
            with self.subTest(name=name), patch.dict(os.environ, dict(GATE, **{name: "wrong"}), clear=True), self.assertRaises(RuntimeError):
                release.check_release_gate()

    def test_push_gate(self):
        env = dict(GATE, GITHUB_EVENT_NAME="push", AUTO_DEPLOY="true")
        env.pop("RELEASE_ENABLED")
        env.pop("BACKUP_CONFIRMED")
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(release.check_release_gate(), SHA)
        for key, value in (("GITHUB_REF", "refs/heads/feature"), ("GITHUB_RUN_ATTEMPT", "2"), ("AUTO_DEPLOY", "false"), ("GITHUB_EVENT_NAME", "pull_request")):
            with self.subTest(key=key), patch.dict(os.environ, dict(env, **{key: value}), clear=True), self.assertRaises(RuntimeError):
                release.check_release_gate()

    def test_automatic_requires_healthy_environment(self):
        self.assertTrue(release.target_ready_for_release(OLD))
        for change in ({"Status": "Updating"}, {"Health": "Red", "HealthStatus": "Degraded"}, {"Health": "Yellow"}):
            self.assertFalse(release.target_ready_for_release(dict(OLD, **change)))

    def test_automatic_requires_live_api_health_before_upload(self):
        env = dict(GATE, GITHUB_EVENT_NAME="push", AUTO_DEPLOY="true")
        with patch.dict(os.environ, env, clear=True), patch.object(release, "check_bundle"), patch.object(release, "get_environment", return_value=OLD), patch.object(release, "get_version", return_value={"SourceBundle": {"S3Bucket": "bucket", "S3Key": "key"}}), patch.object(release, "aws", side_effect=[{"Account": ACCOUNT}, {"LocationConstraint": release.REGION}]) as aws, patch.object(release, "check_health", side_effect=RuntimeError("unhealthy")), self.assertRaises(RuntimeError):
            release.prepare(Path("bundle.zip"))
        self.assertEqual(aws.call_count, 2)

    def test_automatic_compares_actual_live_commit_and_blocks_sensitive_changes(self):
        old_sha = "b" * 40
        prior = "tw-" + old_sha[:12] + "-123-1"
        metadata = {"Description": "GitHub commit " + old_sha, "SourceBundle": {"S3Bucket": release.artifact_bucket(ACCOUNT), "S3Key": release.PREFIX + prior + ".zip"}}
        def output(changed):
            return [subprocess.CompletedProcess([], 0, stdout=SHA + "\n"), subprocess.CompletedProcess([], 0, stdout=""), subprocess.CompletedProcess([], 0, stdout=changed)]
        with patch.object(release, "get_version", return_value=metadata), patch.object(release.subprocess, "run", side_effect=output("src/routes/example.ts\0.github/workflows/backend-delivery.yml\0")) as run:
            release.verify_automatic_source(prior, SHA, ACCOUNT)
            self.assertEqual(run.call_args_list[1].args[0], ["git", "merge-base", "--is-ancestor", old_sha, SHA])
            self.assertEqual(run.call_args_list[2].args[0], ["git", "diff", "--name-only", "--no-renames", "-z", old_sha, SHA, "--"])
        for path in ("sql/004.sql", "src/scripts/runMigration.ts", "src/config/database.ts", "package-lock.json", ".platform/hooks/predeploy/new.sh", "tsconfig.json"):
            with self.subTest(path=path), patch.object(release, "get_version", return_value=metadata), patch.object(release.subprocess, "run", side_effect=output(path + "\0")), self.assertRaisesRegex(RuntimeError, "Manual release required"):
                release.verify_automatic_source(prior, SHA, ACCOUNT)
        with patch.object(release, "get_version", return_value=metadata), patch.object(release.subprocess, "run", side_effect=[subprocess.CompletedProcess([], 0, stdout=SHA), subprocess.CalledProcessError(1, ["git"])]), self.assertRaisesRegex(RuntimeError, "not an ancestor"):
            release.verify_automatic_source(prior, SHA, ACCOUNT)
        with patch.object(release, "get_version", return_value=dict(metadata, Description="unknown")), self.assertRaisesRegex(RuntimeError, "Live source commit"):
            release.verify_automatic_source(prior, SHA, ACCOUNT)

    def test_failed_release_diagnoses_persistent_previous_version_without_redeploying(self):
        with patch.object(release, "get_environment", return_value=OLD) as environment, patch.object(release, "report_live_target") as report, patch.object(release.time, "sleep"), patch.object(release, "summary"), self.assertRaises(RuntimeError):
            release.wait_for_deployment("new")
        self.assertEqual(environment.call_count, 10)
        report.assert_called_once()

    def test_automatic_source_guard_blocks_upload_and_update(self):
        env = dict(GATE, GITHUB_EVENT_NAME="push", AUTO_DEPLOY="true")
        with patch.dict(os.environ, env, clear=True), patch.object(release, "check_bundle"), patch.object(release, "check_target", return_value=(ACCOUNT, release.artifact_bucket(ACCOUNT), OLD)), patch.object(release, "verify_automatic_source", side_effect=RuntimeError("Manual release required")), patch.object(release, "aws") as aws:
            with self.assertRaises(RuntimeError):
                release.prepare(Path("bundle.zip"))
            with self.assertRaises(RuntimeError):
                release.publish(Path("bundle.zip"), OLD["VersionLabel"])
            aws.assert_not_called()

    def test_wrong_environment_is_rejected(self):
        with patch.object(release, "aws", return_value={"Environments": [dict(OLD, EnvironmentId="wrong")]}), self.assertRaises(RuntimeError):
            release.get_environment()

    def test_wrong_account_stops_before_writes(self):
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "aws", return_value={"Account": "wrong"}) as aws, self.assertRaises(RuntimeError):
            release.check_target()
        self.assertEqual(aws.call_count, 1)

    def test_bundle_integrity(self):
        with tempfile.TemporaryDirectory() as root:
            bundle = Path(root) / "bundle.zip"
            members = ["package.json", "package-lock.json", "dist/server.js", "dist/scripts/runMigration.js", "certs/global-bundle.pem", ".platform/hooks/predeploy/01_run_migration.sh"]
            with zipfile.ZipFile(bundle, "w") as archive:
                for name in members:
                    archive.writestr(name, "test fixture")
            bundle.with_suffix(".sha256").write_text(hashlib.sha256(bundle.read_bytes()).hexdigest())
            release.check_bundle(bundle, automatic=False)
            bundle.with_suffix(".sha256").write_text("wrong")
            with self.assertRaises(RuntimeError):
                release.check_bundle(bundle, automatic=False)

    def test_automatic_bundle_excludes_all_migration_and_hook_files(self):
        with tempfile.TemporaryDirectory() as root:
            bundle = Path(root) / "bundle.zip"
            base = ["package.json", "package-lock.json", "dist/server.js", "certs/global-bundle.pem", ".platform/hooks/predeploy/"]
            def write(members):
                with zipfile.ZipFile(bundle, "w") as archive:
                    for name in members:
                        archive.writestr(name, "test fixture")
                bundle.with_suffix(".sha256").write_text(hashlib.sha256(bundle.read_bytes()).hexdigest())
            write(base)
            release.check_bundle(bundle, automatic=True)
            for path in ("sql/001.sql", "dist/scripts/runMigration.js", ".platform/hooks/predeploy/01_run_migration.sh", ".platform/confighooks/postdeploy/other.sh"):
                with self.subTest(path=path):
                    write(base + [path])
                    with self.assertRaisesRegex(RuntimeError, "Automatic ZIP"):
                        release.check_bundle(bundle, automatic=True)

    def test_stored_bundle_mismatch_blocks_release(self):
        with tempfile.TemporaryDirectory() as root:
            bundle = Path(root) / "bundle.zip"
            bundle.write_bytes(b"expected data")
            def wrong_download(*args):
                Path(args[-1]).write_bytes(b"tampered data")
                return {}
            with patch.object(release, "aws", side_effect=wrong_download), self.assertRaises(RuntimeError):
                release.verify_uploaded_bundle(bundle, ACCOUNT, "bucket", "key")

    def test_registered_source_and_status(self):
        for status in ("UNPROCESSED", "Unprocessed", None):
            with self.subTest(status=status), patch.object(release, "get_version", return_value={"SourceBundle": {"S3Bucket": "bucket", "S3Key": "key"}, "Status": status}):
                release.verify_registered_version("label", "bucket", "key")
        for version in ({"SourceBundle": {"S3Bucket": "bucket", "S3Key": "key"}, "Status": "FAILED"},
                        {"SourceBundle": {"S3Bucket": "bucket", "S3Key": "other"}, "Status": "UNPROCESSED"}):
            with patch.object(release, "get_version", return_value=version), self.assertRaises(RuntimeError):
                release.verify_registered_version("label", "bucket", "key")

    def test_new_bundle_rejects_ebextensions(self):
        with tempfile.TemporaryDirectory() as root:
            bundle = Path(root) / "bundle.zip"
            members = ["package.json", "package-lock.json", "dist/server.js", "dist/scripts/runMigration.js", "certs/global-bundle.pem", ".platform/hooks/predeploy/01_run_migration.sh", ".ebextensions/unreviewed.config"]
            with zipfile.ZipFile(bundle, "w") as archive:
                for name in members:
                    archive.writestr(name, "test fixture")
            bundle.with_suffix(".sha256").write_text(hashlib.sha256(bundle.read_bytes()).hexdigest())
            with self.assertRaises(RuntimeError):
                release.check_bundle(bundle, automatic=False)

    def test_release_only_updates_expected_env_version(self):
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "check_bundle"), patch.object(release, "check_target", return_value=(ACCOUNT, release.artifact_bucket(ACCOUNT), OLD)), patch.object(release, "get_environment", return_value=OLD), patch.object(release, "aws") as aws, patch.object(release, "verify_uploaded_bundle"), patch.object(release, "verify_registered_version"), patch.object(release, "wait_for_deployment"), patch.object(release, "suspended_scaling_processes", return_value=frozenset()), patch.object(release, "check_health"), patch.object(release, "summary"):
            prior = release.prepare(Path("bundle.zip"))
            release.publish(Path("bundle.zip"), prior)
            calls = [call.args for call in aws.call_args_list]
            self.assertEqual([call[:2] for call in calls], [("s3api", "put-object"), ("elasticbeanstalk", "create-application-version"), ("elasticbeanstalk", "update-environment")])
            self.assertEqual(calls[-1], ("elasticbeanstalk", "update-environment", "--environment-id", release.ENVIRONMENT_ID, "--version-label", "tw-aaaaaaaaaaaa-123-1"))
            self.assertIn("--if-none-match", calls[0])
            self.assertIn("--no-process", calls[1])

    def test_rejected_update_checks_old_version_without_retry_or_rollback(self):
        def call(*args):
            if args[:2] == ("elasticbeanstalk", "update-environment"):
                raise subprocess.CalledProcessError(254, args)
            return {}
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "check_bundle"), patch.object(release, "check_target", return_value=(ACCOUNT, release.artifact_bucket(ACCOUNT), OLD)), patch.object(release, "get_environment", return_value=OLD) as environment, patch.object(release, "aws", side_effect=call) as aws, patch.object(release, "verify_uploaded_bundle"), patch.object(release, "verify_registered_version"), patch.object(release, "check_health") as health, patch.object(release, "wait_for_deployment") as wait, patch.object(release, "suspended_scaling_processes", return_value=frozenset()), patch.object(release, "summary") as summary, self.assertRaises(subprocess.CalledProcessError):
            prior = release.prepare(Path("bundle.zip"))
            release.publish(Path("bundle.zip"), prior)
        self.assertEqual(environment.call_count, 2)
        self.assertEqual(aws.call_count, 3)
        self.assertEqual(health.call_count, 2)
        wait.assert_not_called()
        summary.assert_any_call("Previous version remains current; API and DB OK after rejected update.")

    def test_concurrent_production_change_prevents_update(self):
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "check_bundle"), patch.object(release, "check_target", return_value=(ACCOUNT, release.artifact_bucket(ACCOUNT), OLD)), patch.object(release, "get_environment", return_value=dict(OLD, VersionLabel="changed")), patch.object(release, "aws") as aws, patch.object(release, "verify_uploaded_bundle"), patch.object(release, "verify_registered_version"), patch.object(release, "summary"), self.assertRaises(RuntimeError):
            prior = release.prepare(Path("bundle.zip"))
            release.publish(Path("bundle.zip"), prior)
        self.assertEqual(aws.call_count, 2)

    def test_publish_refuses_mismatched_prepared_previous_version(self):
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "check_bundle"), patch.object(release, "check_target", return_value=(ACCOUNT, release.artifact_bucket(ACCOUNT), OLD)), patch.object(release, "aws") as aws, self.assertRaises(RuntimeError):
            release.publish(Path("bundle.zip"), "changed")
        aws.assert_not_called()

    def test_new_release_rejected_on_previous_version_mismatch(self):
        with patch.dict(os.environ, dict(GATE, EXPECTED_VERSION="wrong"), clear=True), patch.object(release, "check_bundle"), patch.object(release, "check_target", return_value=(ACCOUNT, release.artifact_bucket(ACCOUNT), OLD)), patch.object(release, "aws") as aws, self.assertRaises(RuntimeError):
            release.prepare(Path("bundle.zip"))
        aws.assert_not_called()

    def test_scaling_group_identity_and_suspension_read_only(self):
        found = {"AutoScalingGroups": [{"AutoScalingGroupARN": release.scaling_group_arn(ACCOUNT), "SuspendedProcesses": [{"ProcessName": "HealthCheck"}]}]}
        with patch.object(release, "aws", return_value=found) as aws:
            self.assertEqual(release.suspended_scaling_processes(ACCOUNT), frozenset({"HealthCheck"}))
            aws.assert_called_once_with("autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", release.SCALING_GROUP_NAME)
        with patch.object(release, "aws", return_value={"AutoScalingGroups": []}), self.assertRaises(RuntimeError):
            release.suspended_scaling_processes(ACCOUNT)

    def test_scaling_change_fails_final_release(self):
        with patch.dict(os.environ, GATE, clear=True), patch.object(release, "check_bundle"), patch.object(release, "check_target", return_value=(ACCOUNT, release.artifact_bucket(ACCOUNT), OLD)), patch.object(release, "get_environment", return_value=OLD), patch.object(release, "aws", return_value={"Status": "Updating"}) as aws, patch.object(release, "verify_uploaded_bundle"), patch.object(release, "verify_registered_version"), patch.object(release, "wait_for_deployment"), patch.object(release, "check_health"), patch.object(release, "suspended_scaling_processes", side_effect=[frozenset(), frozenset({"Launch"})]), patch.object(release, "summary"), self.assertRaisesRegex(RuntimeError, "suspension state changed"):
            release.publish(Path("bundle.zip"), OLD["VersionLabel"])
        aws.assert_called_once_with("elasticbeanstalk", "update-environment", "--environment-id", release.ENVIRONMENT_ID, "--version-label", "tw-aaaaaaaaaaaa-123-1")

    def test_post_deploy_checks_both_health_endpoints_twice(self):
        with patch.object(release, "get_environment", side_effect=[OLD, dict(OLD, VersionLabel="new"), dict(OLD, VersionLabel="new")]), patch.object(release, "check_health") as health, patch.object(release.time, "sleep"):
            release.wait_for_deployment("new")
        self.assertEqual(health.call_count, 2)


if __name__ == "__main__":
    unittest.main()
