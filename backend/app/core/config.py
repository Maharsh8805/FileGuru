import os
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    # MongoDB Config
    MONGODB_URL: str = "mongodb://localhost:27017"
    DATABASE_NAME: str = "fileguru"

    # Pinecone Config
    PINECONE_API_KEY: str
    PINECONE_INDEX_NAME: str = "fileguru"

    # Gemini Config
    GEMINI_API_KEY: str
    GEMINI_MODEL: str = "gemini-2.5-flash"

    # JWT Authentication Config
    JWT_SECRET: str = "supersecretkeychangeinproduction12345"
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRATION_MINUTES: int = 1440

    # Local Storage Config (absolute path based on project root)
    UPLOAD_DIR: str = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "uploads")

    # App Config
    PROJECT_NAME: str = "FileGuru API"
    DEBUG: bool = False

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

settings = Settings(_env_file=os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), ".env"))
