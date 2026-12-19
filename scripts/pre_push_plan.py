"""Resolve Git's outgoing ref updates and verify the actual committed trees.

Paths come from existing workflow push filters, not a second owner manifest.
Canonical main keeps portable unit tests local and full service checks in verified CI.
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
MAIN_CI_ORIGIN = "https://github.com/KobaProduction/WayLane.git"
MAIN_REF = "refs/heads/main"
NODE_WORKFLOW = ".github/workflows/node.yml"
MAIN_CI_DOCS = frozenset({"deploy/node/README.md", "services/agent/README.md"})
UNIT_VERIFY = {
    "backend": "uv run --frozen --group dev python scripts/verify-unit.py",
    "frontend": "./scripts/verify-fast.sh",
}
CI_OWNERS = {"backend": "backend", "frontend": "frontend", "node": "node", "agent": "node"}
UNIT_POLICY_FILES = POLICY_FILES | {
    ".githooks/pre-push", "AGENTS.md",
    "services/backend/scripts/verify-unit.py", "services/backend/scripts/pytest-unit.ini",
    "services/frontend/scripts/verify-fast.sh",
}
CI_GATE_FILES = UNIT_POLICY_FILES | {
    "scripts/verify-layout.py", "services/backend/scripts/lint.py",
    "services/backend/scripts/verify.sh", "services/frontend/scripts/verify.sh", "services/agent/verify.sh",
}
CI_GATE_PREFIXES = (".github/", ".githooks/", "services/node/scripts/")
CI_PATH_LIMIT = 3000  # GitHub Actions push path filtering limit.
CI_SKIP = re.compile(r"\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^[ \t]*skip-checks:[ \t]*true\b",
                     re.I | re.M)
VERIFY_JOB = re.compile(r"(?ms)^  verify:\n(.*?)(?=^  [a-z][a-z_0-9-]*:|\Z)")
FRONTEND_FIXTURE = re.compile(r"services/frontend/tests/[a-z0-9-]+\.mjs")
CI_FIXTURE = re.compile(r"(?m)^ +(?:WAYLANE_VISUAL_BUILD=build )?node (tests/[a-z0-9-]+\.mjs)$")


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


def canonical_remote(root):
    expected = [MAIN_CI_ORIGIN.encode("ascii")]
    push = git(root, "remote", "get-url", "--push", "--all", "origin").stdout.splitlines()
    read = git(root, "ls-remote", "--get-url", MAIN_CI_ORIGIN).stdout.splitlines()
    if push != expected or read != expected or git(root, "replace", "--list").stdout:
        raise ValueError("Windows main CI requires the canonical origin and original Git objects")


def remote_main(root):
    result = subprocess.run(
        ["git", "ls-remote", "--exit-code", "--refs", MAIN_CI_ORIGIN, MAIN_REF],
        cwd=root, env={**git_env(), "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "Never"},
        capture_output=True, timeout=30, check=True,
    )
    fields = result.stdout.decode("ascii").split()
    if len(fields) != 2 or fields[1] != MAIN_REF or not COMMIT_ID.fullmatch(fields[0]):
        raise ValueError("Unable to verify current GitHub main")
    return fields[0]


def existing_main_ci_doc_edit(root, old, target, path):
    if path not in MAIN_CI_DOCS:
        return False
    # Existing regular non-executable files only. files_between uses --no-renames,
    # so moved protected content exposes its original path as well.
    return all(
        git(root, "ls-tree", revision, "--", f":(literal){path}").stdout.split()[:2]
        == [b"100644", b"blob"]
        for revision in (old, target)
    )


def check_main_node_workflow(root, old, target, paths):
    forbidden = (".github/workflows/", "deploy/", "services/agent/", "services/node/scripts/")
    if not paths or any(
        path.casefold().startswith(forbidden) and not existing_main_ci_doc_edit(root, old, target, path)
        for path in paths
    ):
        raise ValueError("Windows main CI does not allow workflow, rollout, Agent or Node gate changes")
    before = git(root, "show", f"{old}:{NODE_WORKFLOW}").stdout.decode("utf-8")
    after = git(root, "show", f"{target}:{NODE_WORKFLOW}").stdout.decode("utf-8")
    if before != after or "    branches: [main, development, migration/waylane-monorepo]" not in after:
        raise ValueError("The unchanged Node workflow must run for pushes to main")
    if "runs-on: ubuntu-latest" not in after or "name: Verify stable Agent source" not in after:
        raise ValueError("The stock Node and Agent Linux checks must remain in GitHub CI")
    patterns = workflow_push_paths(after)
    if not any(item.startswith("services/node/") and item.endswith(".go") and included(item, patterns)
               for item in paths):
        raise ValueError("Windows main CI requires a real Node Go change matching the Node workflow")


def windows_main_ci_plan(root, incoming, remote, url):
    if sys.platform != "win32" or remote != "origin" or url != MAIN_CI_ORIGIN:
        raise ValueError("Windows main CI is limited to Windows and the canonical WayLane origin")
    rows = list(incoming)
    if len(rows) != 1 or len(rows[0].split()) != 4:
        raise ValueError("Windows main CI requires exactly one update to existing main")
    local, sha, ref, old = rows[0].split()
    if (local == "(delete)" or ref != MAIN_REF or old == sha or
            any(not COMMIT_ID.fullmatch(value) or not value.strip("0") for value in (old, sha))):
        raise ValueError("Windows main CI does not allow tags, new refs, deletion or a no-op")
    canonical_remote(root)
    if remote_main(root) != old:
        raise ValueError("GitHub main changed; re-review the candidate")
    if commit(root, sha).stdout.decode("ascii").strip() != sha or git(
        root, "merge-base", "--is-ancestor", old, sha, check=False,
    ).returncode:
        raise ValueError("Windows main CI requires an exact fast-forward commit")
    check_main_node_workflow(root, old, sha, files_between(root, old, sha))
    return {sha: push_plan(root, rows)[sha] - {"node", "agent"}}


def unit_policy_update(paths):
    return ".githooks/pre-push" in paths and all(FRONTEND_FIXTURE.fullmatch(path)
                                                for path in paths - UNIT_POLICY_FILES)


def has_stock_ci_steps(source, owner, component):
    job = VERIFY_JOB.search(source)
    if not job or re.search(r"(?m)^ +(?:if|continue-on-error):", job[1]):
        return False
    body = job[1]
    if "    runs-on: ubuntu-latest\n" not in body:
        return False
    if f"        working-directory: services/{owner}\n" not in body:
        return False
    if component == "agent":
        return ("      - name: Verify stable Agent source\n"
                "        working-directory: services/agent\n"
                "        run: ./verify.sh\n") in body
    if component == "backend" and "        run: python ../../scripts/test_pre_push_plan.py\n" not in body:
        return False
    commands = {line.strip().removeprefix("- ").removeprefix("run: ")
                for line in body.splitlines() if line.strip().startswith(("run: ", "- run: "))}
    return set(VERIFY[component]) <= commands


def ci_covers(root, old, target, paths, component):
    owner = CI_OWNERS[component]
    path = f".github/workflows/{owner}.yml"
    before = git(root, "show", f"{old}:{path}", check=False)
    after = git(root, "show", f"{target}:{path}", check=False)
    if before.returncode or after.returncode or before.stdout != after.stdout:
        return False
    source = after.stdout.decode("utf-8")
    push = source.split("\n  push:\n", 1)[-1].split("\n  pull_request:", 1)[0]
    if not re.search(r"(?m)^    branches: \[main(?:, [\w/-]+)*\]$", push):
        return False
    try:
        paths_match = any(included(item, workflow_push_paths(source)) for item in paths)
    except (IndexError, ValueError):
        return False
    if not paths_match or not has_stock_ci_steps(source, owner, component):
        return False
    if component == "frontend" and unit_policy_update(paths):
        invoked = {f"services/frontend/{path}" for path in CI_FIXTURE.findall(VERIFY_JOB.search(source)[1])}
        return paths - UNIT_POLICY_FILES <= invoked
    return True


def ci_main_range(root, rows, remote, url):
    if len(rows) != 1 or remote != "origin" or url != MAIN_CI_ORIGIN:
        return None
    local, sha, ref, old = rows[0].split()
    if local == "(delete)" or ref != MAIN_REF or old == sha or not old.strip("0"):
        return None
    try:
        canonical_remote(root)
    except (ValueError, subprocess.SubprocessError):
        return None
    # Git supplies the exact receiving ref from this push session. Its
    # receive-pack still enforces the update if main advances after this hook.
    if git(root, "merge-base", "--is-ancestor", old, sha, check=False).returncode:
        return None
    paths = files_between(root, old, sha)
    if not paths or len(paths) > CI_PATH_LIMIT:
        return None
    if not unit_policy_update(paths) and (
        paths & CI_GATE_FILES or any(path.casefold().startswith(CI_GATE_PREFIXES) for path in paths)
    ):
        return None
    messages = git(root, "log", "--format=%B", f"{old}..{sha}").stdout.decode("utf-8", errors="replace")
    return None if CI_SKIP.search(messages) else (old, sha, paths)


def main_ci_push_plan(root, incoming, remote, url):
    rows = list(incoming)
    plan = push_plan(root, rows)
    candidate = ci_main_range(root, rows, remote, url)
    if candidate is None:
        return plan, set()
    old, sha, paths = candidate
    if unit_policy_update(paths):
        # This exact tooling-only range contains no Node, Agent or Compose inputs.
        units = set(UNIT_VERIFY)
        if all(ci_covers(root, old, sha, paths, owner) for owner in units):
            return {sha: {"push-policy"}}, units
        return plan, set()
    deferred = {owner for owner in plan[sha] & CI_OWNERS.keys() if ci_covers(root, old, sha, paths, owner)}
    return {sha: plan[sha] - deferred}, deferred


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


def verify_tree(root, revision, checks, shell, deferred=()):
    units = UNIT_VERIFY.keys() & set(deferred)
    print(f"[pre-push] {revision} local full checks: {', '.join(sorted(checks)) or 'none'}; "
          f"portable units: {', '.join(sorted(units)) or 'none'}; layout", flush=True)
    with exact_checkout(root, revision) as checkout:
        if "push-policy" in checks:
            subprocess.run([sys.executable, "scripts/test_pre_push_plan.py"], cwd=checkout, env=git_env(), check=True)
        for component in VERIFY:
            commands = VERIFY[component] if component in checks else ()
            if component in units:
                commands = (UNIT_VERIFY[component],)
            for command in commands:
                subprocess.run([shell, "-c", command], cwd=checkout / "services" / component,
                               env=git_env(), check=True)
        subprocess.run([sys.executable, "scripts/verify-layout.py"], cwd=checkout, env=git_env(), check=True)
    if "compose" in checks:
        print("[pre-push] Compose validation and deployment smoke run separately in GitHub CI", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("shell", help="absolute path to the calling Git Bash executable")
    parser.add_argument("--plan-only", action="store_true", help="inspect affected checks without running them")
    parser.add_argument("--windows-main-linux-ci", action="store_true")
    parser.add_argument("--remote")
    parser.add_argument("--url")
    args = parser.parse_args()
    root = Path.cwd()
    try:
        rows = list(sys.stdin)
        if (args.remote is None) != (args.url is None):
            raise ValueError("Remote name and URL must be supplied together")
        if args.windows_main_linux_ci:
            windows_main_ci_plan(root, rows, args.remote, args.url)
        plan, deferred = main_ci_push_plan(root, rows, args.remote, args.url)
        if deferred and not args.plan_only:
            owners = ", ".join(sorted(deferred))
            print(f"[pre-push] GitHub main CI runs full stock checks: {owners}. "
                  "Verify the exact pushed SHA in GitHub Actions.", flush=True)
        for revision, checks in plan.items():
            if args.plan_only:
                print(revision, ",".join(sorted(checks)))
            else:
                verify_tree(root, revision, checks, args.shell, deferred)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Pre-push refused: {error}\n")


if __name__ == "__main__":
    main()
