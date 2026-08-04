import os
import shutil
from abc import ABC, abstractmethod
from app.core.config import settings

class StorageService(ABC):
    @abstractmethod
    def save_file(self, file_data: bytes, relative_path: str) -> str:
        """
        Saves a file to storage and returns its relative or absolute path.
        """
        pass

    @abstractmethod
    def get_file(self, relative_path: str) -> bytes:
        """
        Retrieves file bytes from storage.
        """
        pass

    @abstractmethod
    def delete_file(self, relative_path: str) -> None:
        """
        Deletes file from storage.
        """
        pass


class LocalStorageService(StorageService):
    def __init__(self, base_dir: str = settings.UPLOAD_DIR):
        self.base_dir = base_dir
        if not os.path.exists(self.base_dir):
            os.makedirs(self.base_dir)

    def _get_full_path(self, relative_path: str) -> str:
        # Prevent path traversal attacks
        safe_path = os.path.normpath(relative_path).lstrip("/\\")
        return os.path.join(self.base_dir, safe_path)

    def save_file(self, file_data: bytes, relative_path: str) -> str:
        full_path = self._get_full_path(relative_path)
        os.makedirs(os.path.dirname(full_path), exist_ok=True)
        
        with open(full_path, "wb") as f:
            f.write(file_data)
            
        return relative_path

    def get_file(self, relative_path: str) -> bytes:
        full_path = self._get_full_path(relative_path)
        if not os.path.exists(full_path):
            raise FileNotFoundError(f"File not found at path: {relative_path}")
            
        with open(full_path, "rb") as f:
            return f.read()

    def delete_file(self, relative_path: str) -> None:
        full_path = self._get_full_path(relative_path)
        if os.path.exists(full_path):
            os.remove(full_path)
            
            # Clean up empty parent directories if any
            parent = os.path.dirname(full_path)
            while parent != self.base_dir:
                try:
                    if not os.listdir(parent):
                        os.rmdir(parent)
                        parent = os.path.dirname(parent)
                    else:
                        break
                except OSError:
                    break


# Instantiated storage helper
storage_service = LocalStorageService()
