# -*- coding: utf-8 -*-
"""OpenSSH public-key parsing and validation (pure helpers, no host calls)."""
import base64
import binascii
import hashlib
import re

from .errors import AppError

SUPPORTED_TYPES = frozenset([
    "ssh-ed25519",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
    "ssh-rsa",
])
KNOWN_TYPE_RE = re.compile(r"^(?:ssh-|ecdsa-sha2-|sk-|rsa-sha2-)[A-Za-z0-9@._-]+$")
ECDSA_CURVES = {
    "ecdsa-sha2-nistp256": ("nistp256", 65),
    "ecdsa-sha2-nistp384": ("nistp384", 97),
    "ecdsa-sha2-nistp521": ("nistp521", 133),
}
MAX_KEY_LINE = 4096
MAX_KEY_COMMENT = 256


def _invalid(message):
    raise AppError("VALIDATION_ERROR", message, {"field": "public_key"})


def _read_ssh_string(blob, offset):
    if offset + 4 > len(blob):
        raise ValueError("short length")
    length = int.from_bytes(blob[offset:offset + 4], "big")
    offset += 4
    if length < 0 or offset + length > len(blob):
        raise ValueError("short value")
    return blob[offset:offset + length], offset + length


def decode_key_blob(b64_text):
    if not isinstance(b64_text, str) or not b64_text:
        raise ValueError("empty key")
    if any(ch.isspace() for ch in b64_text):
        raise ValueError("space in key")
    try:
        raw = b64_text.encode("ascii")
    except UnicodeEncodeError:
        raise ValueError("non-ascii key")
    padded = raw + b"=" * (-len(raw) % 4)
    try:
        blob = base64.b64decode(padded, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("bad base64")
    if not blob or len(blob) > 16384:
        raise ValueError("bad blob length")
    return blob


def fingerprint_from_blob(blob):
    digest = hashlib.sha256(blob).digest()
    return "SHA256:" + base64.b64encode(digest).decode("ascii").rstrip("=")


def _split_blob_type(blob):
    embedded, offset = _read_ssh_string(blob, 0)
    try:
        key_type = embedded.decode("ascii")
    except UnicodeDecodeError:
        raise ValueError("bad type")
    if not KNOWN_TYPE_RE.match(key_type):
        raise ValueError("bad type")
    return key_type, offset


def _check_supported_blob(key_type, blob, offset):
    if key_type not in SUPPORTED_TYPES:
        _invalid("仅支持 Ed25519、ECDSA 和不少于 2048 位的 RSA 公钥（不支持 DSA、证书类与安全密钥类型）")
    try:
        if key_type == "ssh-ed25519":
            key, end = _read_ssh_string(blob, offset)
            if len(key) != 32 or end != len(blob):
                _invalid("Ed25519 公钥内容不完整或长度不正确")
            return
        if key_type in ECDSA_CURVES:
            curve_name, expected_len = ECDSA_CURVES[key_type]
            curve, offset = _read_ssh_string(blob, offset)
            point, end = _read_ssh_string(blob, offset)
            if curve.decode("ascii", "replace") != curve_name:
                _invalid("ECDSA 公钥的曲线与类型不一致")
            if len(point) != expected_len or not point.startswith(b"\x04") or end != len(blob):
                _invalid("ECDSA 公钥内容不完整或长度不正确")
            return
        if key_type == "ssh-rsa":
            exponent, offset = _read_ssh_string(blob, offset)
            modulus, end = _read_ssh_string(blob, offset)
            if end != len(blob) or not exponent or not modulus:
                _invalid("RSA 公钥内容不完整")
            e_value = int.from_bytes(exponent, "big", signed=False)
            n_value = int.from_bytes(modulus, "big", signed=False)
            bits = n_value.bit_length()
            if e_value < 3 or n_value <= 0:
                _invalid("RSA 公钥参数不合法")
            if bits < 2048:
                _invalid("RSA 公钥长度不足 2048 位")
            if bits > 16384:
                _invalid("RSA 公钥长度超出支持范围")
            return
    except AppError:
        raise
    except (ValueError, IndexError, UnicodeError):
        _invalid("公钥内容不完整或格式不正确")
    _invalid("不支持的公钥类型")


def _parse_tokens(tokens):
    """Return (key_index, key_type, b64, blob) for a recognized key or None."""
    limit = len(tokens) - 1
    for index in range(max(0, limit)):
        token = tokens[index]
        if not KNOWN_TYPE_RE.match(token):
            continue
        try:
            blob = decode_key_blob(tokens[index + 1])
            embedded_type, _ = _split_blob_type(blob)
        except (ValueError, UnicodeError):
            continue
        if embedded_type != token:
            continue
        return index, token, tokens[index + 1], blob
    return None


def parse_authorized_keys(text):
    """Parse an authorized_keys file without rejecting unusual existing lines.

    Returns {"keys": [...], "unrecognized": int}. Original line indexes are kept
    so the service can remove exactly the lines that own a fingerprint.
    """
    keys = []
    unrecognized = 0
    for line_index, raw_line in enumerate((text or "").splitlines()):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        tokens = line.split()
        parsed = _parse_tokens(tokens)
        if not parsed:
            unrecognized += 1
            continue
        index, key_type, b64_text, blob = parsed
        comment = " ".join(tokens[index + 2:]).strip()
        supported = key_type in SUPPORTED_TYPES
        if supported:
            try:
                _, offset = _split_blob_type(blob)
                _check_supported_blob(key_type, blob, offset)
            except AppError:
                supported = False
        keys.append({
            "line_index": line_index,
            "raw": raw_line,
            "type": key_type,
            "public_key": key_type + " " + b64_text,
            "b64": b64_text,
            "blob": blob,
            "comment": comment,
            "options_present": index > 0,
            "fingerprint": fingerprint_from_blob(blob),
            "supported": supported,
        })
    return {"keys": keys, "unrecognized": unrecognized}


def parse_public_key_for_add(host, raw_text):
    """Validate one plain public-key line intended for a new authorized_keys entry."""
    if not isinstance(raw_text, str):
        _invalid("公钥必须是文本")
    text = raw_text.strip()
    if not text:
        _invalid("请粘贴一个 SSH 公钥")
    if "\n" in text or "\r" in text:
        _invalid("一次只能添加一个公钥，请删除多余的行")
    if len(text) > MAX_KEY_LINE:
        _invalid("公钥内容过长")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        _invalid("公钥不能包含控制字符")
    tokens = text.split()
    if len(tokens) < 2 or not KNOWN_TYPE_RE.match(tokens[0]):
        _invalid("仅支持不带 options 的 OpenSSH 公钥，请粘贴以 ssh-ed25519、ecdsa-sha2- 或 ssh-rsa 开头的单行公钥")
    key_type, b64_text = tokens[0], tokens[1]
    comment = " ".join(tokens[2:]).strip()
    if len(comment) > MAX_KEY_COMMENT:
        _invalid("公钥备注不能超过 256 个字符")
    try:
        blob = decode_key_blob(b64_text)
        embedded_type, offset = _split_blob_type(blob)
    except (ValueError, UnicodeError):
        _invalid("公钥内容不是有效的 OpenSSH 公钥")
    if embedded_type != key_type:
        _invalid("公钥类型与内容不一致")
    _check_supported_blob(key_type, blob, offset)
    canonical = key_type + " " + b64_text + ((" " + comment) if comment else "")
    host.check_public_key_with_tool(canonical)
    return {
        "type": key_type,
        "b64": b64_text,
        "blob": blob,
        "comment": comment,
        "line": canonical,
        "public_key": key_type + " " + b64_text,
        "fingerprint": fingerprint_from_blob(blob),
        "options_present": False,
        "supported": True,
    }


def append_key_text(existing, line):
    prefix = existing or ""
    if prefix and not prefix.endswith("\n"):
        prefix += "\n"
    return prefix + line + "\n"


def remove_fingerprint_text(text, fingerprint):
    """Remove all parsed lines carrying fingerprint, leaving every other byte alone."""
    parsed = parse_authorized_keys(text)
    indexes = set(item["line_index"] for item in parsed["keys"] if item["fingerprint"] == fingerprint)
    if not indexes:
        return text, 0
    lines = text.splitlines(True)
    kept = [line for idx, line in enumerate(lines) if idx not in indexes]
    return "".join(kept), len(indexes)

