from fastapi import Request, FastAPI
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from bson.errors import InvalidId

class FileGuruException(Exception):
    """Base exception for FileGuru applications."""
    def __init__(self, message: str, status_code: int = 500):
        self.message = message
        self.status_code = status_code
        super().__init__(message)

class DatabaseException(FileGuruException):
    """Database query or connection failure."""
    def __init__(self, message: str):
        super().__init__(message, status_code=503)

class ServiceUnavailableException(FileGuruException):
    """External API or third-party service offline."""
    def __init__(self, message: str):
        super().__init__(message, status_code=502)

def register_exception_handlers(app: FastAPI):
    @app.exception_handler(FileGuruException)
    async def fileguru_exception_handler(request: Request, exc: FileGuruException):
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.message}
        )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(request: Request, exc: RequestValidationError):
        return JSONResponse(
            status_code=422,
            content={
                "detail": "Input validation failed.",
                "errors": exc.errors()
            }
        )

    @app.exception_handler(InvalidId)
    async def bson_invalid_id_handler(request: Request, exc: InvalidId):
        return JSONResponse(
            status_code=400,
            content={"detail": "Invalid resource identifier format."}
        )
