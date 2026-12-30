"""Read-only Python API introspection for TrueSig. Never installs packages."""
import difflib
from hashlib import sha256
import importlib
import importlib.metadata
import inspect
import json
import re
import sys

PKG_RE = re.compile(r"^[A-Za-z0-9_.-]{1,80}$")
SYM_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]{0,120}$")
DEP_RE = re.compile(r"\b(deprecated|DeprecationWarning|PendingDeprecationWarning)\b", re.I)
REPL_RE = re.compile(r"(?:use|replaced by|prefer|instead use)\s+([`'\"]?[A-Za-z_][A-Za-z0-9_.()]{1,60}[`'\"]?)", re.I)
STDLIB = getattr(sys, "stdlib_module_names", frozenset())
KNOWN_DEPRECATED = {
    "optparse": "argparse",
    "imp": "importlib",
    "cgi": "email.message / multipart",
    "pipes": "shlex",
    "telnetlib": "asyncio / socket",
}


def py_version():
    v = sys.version_info
    return f"{v.major}.{v.minor}.{v.micro}"


def package_version(pkg):
    root = pkg.split(".")[0]
    if root in STDLIB:
        return f"stdlib-py{py_version()}"
    try:
        return importlib.metadata.version(root)
    except importlib.metadata.PackageNotFoundError:
        try:
            mod = importlib.import_module(root)
            return str(getattr(mod, "__version__", "unknown"))
        except Exception:
            return None


def safe_repr(val):
    try:
        text = repr(val)
    except Exception:
        return "<unrepresentable>"
    return text if len(text) <= 80 else text[:77] + "..."


def check_deprecation(obj, doc):
    deprecated = False
    hint = None
    if doc and DEP_RE.search(doc):
        deprecated = True
        m = REPL_RE.search(doc)
        if m:
            hint = m.group(1).strip("`'\"")
    if not deprecated:
        try:
            src = inspect.getsource(obj)
            if "DeprecationWarning" in src or "@deprecated" in src:
                deprecated = True
                m = REPL_RE.search(src)
                if m:
                    hint = m.group(1).strip("`'\"")
        except Exception:
            pass
    return deprecated, hint


def inspect_symbol(req):
    pkg = str(req.get("package", "")).strip()
    sym = str(req.get("symbol", "")).strip()
    want_ver = req.get("version")
    if want_ver is not None:
        want_ver = str(want_ver).strip() or None

    if not PKG_RE.fullmatch(pkg) or ".." in pkg or pkg.startswith("."):
        return {"data_only": True, "error": "InvalidPackageName"}
    if not SYM_RE.fullmatch(sym) or ".." in sym:
        return {"data_only": True, "error": "InvalidSymbolName"}

    parts = sym.split(".")
    if any(p.startswith("__") and p.endswith("__") for p in parts):
        return {"data_only": True, "error": "ForbiddenSymbol"}

    installed_ver = package_version(pkg)
    try:
        mod = importlib.import_module(pkg)
    except Exception:
        return {
            "data_only": True,
            "ecosystem": "python",
            "package": pkg,
            "symbol": sym,
            "requested_version": want_ver,
            "installed_version": None,
            "version_match": False,
            "exists": False,
            "suggestions": [],
            "warnings": [f"Package '{pkg}' is not installed in the local sandbox environment."],
        }

    obj = mod
    parent = mod
    missing_at = None
    for part in parts:
        parent = obj
        if hasattr(obj, part):
            obj = getattr(obj, part)
        else:
            missing_at = part
            break

    version_match = (
        True if not want_ver
        else bool(installed_ver and (want_ver in installed_ver or installed_ver == want_ver))
    )
    warnings = []
    if want_ver and not version_match:
        warnings.append(
            f"Requested version '{want_ver}', but local sandbox has '{installed_ver}'."
        )

    base = {
        "data_only": True,
        "ecosystem": "python",
        "package": pkg,
        "symbol": sym,
        "requested_version": want_ver,
        "installed_version": installed_ver or "unknown",
        "version_match": version_match,
        "warnings": warnings,
    }

    if missing_at is not None:
        pool = [name for name in dir(parent) if not name.startswith("_")]
        matches = difflib.get_close_matches(missing_at, pool, n=5, cutoff=0.45)
        prefix = sym[: sym.rfind(".") + 1] if "." in sym else ""
        res = {
            **base,
            "exists": False,
            "missing_segment": missing_at,
            "suggestions": [f"{pkg}.{prefix}{m}" for m in matches],
        }
        res["evidence_sha256"] = sha256(json.dumps(res, sort_keys=True).encode("utf-8")).hexdigest()
        return res

    doc = (inspect.getdoc(obj) or "").strip()
    doc_summary = doc.splitlines()[0][:240] if doc else ""
    deprecated, hint = check_deprecation(obj, doc)

    # Module-level deprecation fallback (e.g. optparse)
    root_pkg = pkg.split(".")[0]
    if not deprecated and root_pkg in KNOWN_DEPRECATED:
        deprecated = True
        hint = KNOWN_DEPRECATED[root_pkg]
    if not deprecated:
        mod_doc = (inspect.getdoc(mod) or "").strip()
        if mod_doc and DEP_RE.search(mod_doc):
            deprecated = True
            m = REPL_RE.search(mod_doc)
            if m:
                hint = m.group(1).strip("`'\"")

    sig_str = None
    params = []
    return_annotation = None
    try:
        sig = inspect.signature(obj)
        sig_str = f"{pkg}.{sym}{sig}"
        for p in sig.parameters.values():
            params.append({
                "name": p.name,
                "kind": str(p.kind.name).lower(),
                "required": p.default is inspect.Parameter.empty and p.kind not in (
                    inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD
                ),
                "default": None if p.default is inspect.Parameter.empty else safe_repr(p.default),
                "annotation": None if p.annotation is inspect.Parameter.empty else str(p.annotation)[:80],
            })
        if sig.return_annotation is not inspect.Signature.empty:
            return_annotation = str(sig.return_annotation)[:80]
    except (TypeError, ValueError):
        sig_str = f"{pkg}.{sym} ({type(obj).__name__})"

    res = {
        **base,
        "exists": True,
        "kind": (
            "class" if inspect.isclass(obj)
            else "async_function" if inspect.iscoroutinefunction(obj)
            else "callable" if callable(obj)
            else type(obj).__name__
        ),
        "signature": sig_str,
        "parameters": params,
        "return_annotation": return_annotation,
        "deprecated": deprecated,
        "replacement_hint": hint,
        "doc_summary": doc_summary,
        "suggestions": [],
    }
    res["evidence_sha256"] = sha256(json.dumps(res, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    return res


def main():
    raw = sys.stdin.buffer.read().decode("utf-8") if len(sys.argv) < 2 else sys.argv[1]
    try:
        req = json.loads(raw)
        out = inspect_symbol(req)
    except Exception:
        sys.stdout.buffer.write(json.dumps({"data_only": True, "error": "IntrospectionFailed"}).encode("utf-8"))
        return 1
    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    return 1 if out.get("error") else 0


if __name__ == "__main__":
    sys.exit(main())
