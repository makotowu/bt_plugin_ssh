# -*- coding: utf-8 -*-
"""Domain errors and the plugin response envelope."""


class AppError(Exception):
    """An expected failure with a stable code and a user-facing message."""

    def __init__(self, code, message, details=None):
        super(AppError, self).__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}


def ok(data=None, msg=""):
    return {"status": True, "msg": msg, "data": {} if data is None else data}


def fail(code, message, details=None):
    return {"status": False, "msg": message, "data": {"code": code, "details": details or {}}}

