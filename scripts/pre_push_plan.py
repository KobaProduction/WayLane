"""Resolve Git's outgoing ref updates and verify the actual committed trees.

Paths come from existing workflow push filters, not a second owner manifest.
Full offline/PG suites, Docker builds and Compose smoke remain CI gates.
"""
import argparse
from collections import defaultdict
from contextlib import contextmanager
from functools import lru_cache
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

WORKFLOWS = ("backend", "frontend", "node", "compose")
VERIFY = {
    "backend": ("./scripts/verify.sh", "uv run --frozen --group dev python scripts/lint.py"),
    "frontend": ("./scripts/verify.sh",),
    "node": ("./scripts/verify.sh",),
    "agent": ("./verify.sh",),
}
COMMIT_ID = re.compile(r"[0-9a-f]{40}(?:[0-9a-f]{24})?")
POLICY_FILES = {"scripts/pre_push_plan.py", "scripts/test_pre_push_plan.py"}


def git(root, *args, check=True):
    return subprocess.run(["git", *args], cwd=root, env=git_env(), capture_output=True, check=check)


def git_env():
    # Keep nested Git in the explicit cwd, even when the caller uses GIT_DIR
    # or a different index while running the hook.
    own = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR")
    return {key: value for key, value in os.environ.items() if key not in own}


def commit(root, object_id):
    return git(root, "rev-parse", "--verify", f"{object_id}^{{commit}}", check=False)


def workflow_push_paths(source):
    section = source.split("\n  push:\n", 1)[1].split("\n  pull_request:", 1)[0]
    lines = section.split("\n    paths:\n", 1)[1].splitlines()
    patterns = []
    for line in lines:
        if not line.startswith("      - "):
            break
        value = line.removeprefix("      - ").strip()
        patterns.append(value.strip('"').strip("'"))
    if not patterns or any(not re.fullmatch(r"[a-zA-Z0-9_.!/-]+[*a-zA-Z0-9_.!/-]*", item)
                           for item in patterns):
        raise ValueError("Unsupported workflow push path syntax")
    return patterns


@lru_cache(maxsize=256)
def compile_path(pattern):
    expanded = {"**/": r"(?:[^/]+/)*", "**": ".*", "*": "[^/]*"}
    parts = re.split(r"(\*\*/|\*\*|\*)", pattern)
    return re.compile("".join(expanded.get(part, re.escape(part)) for part in parts))


def included(path, patterns):
    matched = False
    for pattern in patterns:
        if compile_path(pattern.removeprefix("!")).fullmatch(path):
            matched = not pattern.startswith("!")
    return matched


def files_between(root, old, target):
    if not old.strip("0") or commit(root, old).returncode:
        # Without the receiver's base, don't infer a narrower scope from a
        # stale tracking ref (new branch/tag or shallow checkout).
        return None
    changed = git(root, "diff", "--no-renames", "--name-only", "-z", old, target, "--").stdout
    return set(os.fsdecode(changed).split("\0")) - {""}


def selected_checks(root, tree, paths):
    if paths is None or paths & POLICY_FILES:
        return set(WORKFLOWS) | {"agent"}
    selected = set()
    for owner in WORKFLOWS:
        workflow = git(root, "show", f"{tree}:.github/workflows/{owner}.yml", check=False)
        if workflow.returncode:
            raise ValueError(f"{tree}: cannot find required {owner} workflow policy")
        patterns = workflow_push_paths(workflow.stdout.decode("utf-8"))
        if any(included(path, patterns) for path in paths):
            selected.add(owner)
    if any(path.startswith("services/agent/") for path in paths):
        selected.add("agent")
    return selected


def release_tag_check(ref):
    for owner in VERIFY:
        if ref.startswith(f"refs/tags/{owner}-v"):
            return {owner}
    return set()


def push_plan(root, incoming):
    plan = defaultdict(set)
    for line in incoming:
        local_ref, local_id, remote_ref, remote_id = line.split()
        if not COMMIT_ID.fullmatch(local_id) or not COMMIT_ID.fullmatch(remote_id):
            raise ValueError("Invalid Git ref update object IDs")
        if local_ref == "(delete)" and not local_id.strip("0"):
            continue
        target = commit(root, local_id)
        if target.returncode:
            raise ValueError(f"{remote_ref} does not resolve to a local commit")
        sha = target.stdout.decode("ascii").strip()
        paths = files_between(root, remote_id, sha)
        plan[sha].update(selected_checks(root, sha, paths) | release_tag_check(remote_ref))
    return dict(plan)


def is_clean_target(root, revision):
    return (git(root, "rev-parse", "HEAD").stdout.decode("ascii").strip() == revision
            and not git(root, "status", "--porcelain").stdout)


@contextmanager
def exact_checkout(root, revision):
    if is_clean_target(root, revision):
        yield root
        return
    with tempfile.TemporaryDirectory(prefix="waylane-prepush-") as directory:
        checkout = Path(directory).resolve() / "outgoing"
        git(root, "worktree", "add", "--detach", str(checkout), revision)
        try:
            yield checkout
        finally:
            # Drop only the exact disposable checkout created here. Never use
            # force or a cleanup command against the operator's worktree.
            git(root, "worktree", "remove", str(checkout))


def verify_tree(root, revision, checks, shell):
    print(f"[pre-push] {revision} affected checks: {', '.join(sorted(checks)) or 'layout only'}", flush=True)
    with exact_checkout(root, revision) as checkout:
        for component, checks_for_component in VERIFY.items():
            if component in checks:
                for command in checks_for_component:
                    subprocess.run([shell, "-c", command], cwd=checkout / "services" / component,
                                   env=git_env(), check=True)
        subprocess.run([sys.executable, "scripts/verify-layout.py"], cwd=checkout, env=git_env(), check=True)
    if "compose" in checks:
        print("[pre-push] Compose validation and deployment smoke run separately in GitHub CI", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("shell", help="absolute path to the calling Git Bash executable")
    parser.add_argument("--plan-only", action="store_true", help="inspect affected checks without running them")
    args = parser.parse_args()
    root = Path.cwd()
    try:
        for revision, checks in push_plan(root, sys.stdin).items():
            if args.plan_only:
                print(revision, ",".join(sorted(checks)))
            else:
                verify_tree(root, revision, checks, args.shell)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Pre-push refused: {error}\n")


if __name__ == "__main__":
    main()
