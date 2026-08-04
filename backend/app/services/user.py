import logging
from datetime import datetime, timezone
from typing import Optional, Dict, Any
from bson import ObjectId
from app.core.database import get_database
from app.core.security import hash_password
from app.models.schemas import UserCreate

logger = logging.getLogger(__name__)

class UserService:
    @staticmethod
    async def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
        db = get_database()
        user = await db["users"].find_one({"email": email.lower().strip()})
        return user

    @staticmethod
    async def get_user_by_id(user_id: str) -> Optional[Dict[str, Any]]:
        db = get_database()
        try:
            user = await db["users"].find_one({"_id": ObjectId(user_id)})
            return user
        except Exception as e:
            logger.error(f"Invalid ObjectId format for user search: {user_id}. Error: {e}")
            return None

    @staticmethod
    async def check_email_uniqueness(email: str) -> bool:
        user = await UserService.get_user_by_email(email)
        return user is None

    @staticmethod
    async def create_user(user_in: UserCreate) -> Dict[str, Any]:
        db = get_database()
        password_hash = hash_password(user_in.password)
        
        user_doc = {
            "email": user_in.email.lower().strip(),
            "password_hash": password_hash,
            "full_name": user_in.full_name.strip(),
            "is_active": True,
            "last_login": None,
            "created_at": datetime.now(timezone.utc)
        }
        
        result = await db["users"].insert_one(user_doc)
        user_doc["_id"] = result.inserted_id
        return user_doc

    @staticmethod
    async def update_last_login(user_id: str) -> None:
        db = get_database()
        try:
            await db["users"].update_one(
                {"_id": ObjectId(user_id)},
                {"$set": {"last_login": datetime.now(timezone.utc)}}
            )
        except Exception as e:
            logger.error(f"Failed to update last_login for user {user_id}: {e}")
