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
