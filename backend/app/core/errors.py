"""Domain exceptions mapped to HTTP responses in app.main."""


class RecallError(Exception):
    status_code = 500
    code = "internal_error"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class ConfigurationError(RecallError):
    status_code = 503
    code = "configuration_error"


class NotFoundError(RecallError):
    status_code = 404
    code = "not_found"


class ConflictError(RecallError):
    status_code = 409
    code = "conflict"


class InvalidImageError(RecallError):
    status_code = 422
    code = "invalid_image"


class ImageTooLargeError(RecallError):
    status_code = 413
    code = "image_too_large"


class StorageError(RecallError):
    status_code = 502
    code = "storage_error"


class DatabaseError(RecallError):
    status_code = 502
    code = "database_error"


class AuthenticationError(RecallError):
    status_code = 401
    code = "unauthenticated"


class CameraConflictError(RecallError):
    status_code = 409
    code = "camera_conflict"


class UpgradeRequiredError(RecallError):
    """The user's membership tier doesn't include this, or a quota is used up.

    `required_tier` tells the frontend which plan to offer."""

    status_code = 402
    code = "upgrade_required"

    def __init__(self, message: str, required_tier: str | None = None) -> None:
        super().__init__(message)
        self.required_tier = required_tier


class WhopError(RecallError):
    status_code = 502
    code = "whop_error"


class WebhookVerificationError(RecallError):
    status_code = 401
    code = "invalid_webhook"


class PlanRequiredError(RecallError):
    """The free trial is over and no paid plan is active: the app is locked."""

    status_code = 402
    code = "plan_required"


class BiltError(RecallError):
    """Bilt (Member MCP or Checkout) refused or failed a request."""

    status_code = 502
    code = "bilt_error"


class BiltNotConnectedError(RecallError):
    """The user hasn't signed in with Bilt, or the sign-in has expired."""

    status_code = 409
    code = "bilt_not_connected"
