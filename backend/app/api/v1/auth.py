from datetime import datetime, timezone, timedelta
from fastapi import APIRouter, Depends, HTTPException, status
from app.api.dependencies import get_db, get_current_active_user
from app.core.security import verify_password, create_access_token
from app.services.user import UserService
from app.models.schemas import UserCreate, UserLogin, UserOut, Token

router = APIRouter()

# Helper for login rate limiting check
async def check_login_rate_limit(email: str, db) -> None:
    record = await db["failed_logins"].find_one({"email": email.lower().strip()})
    if record:
        attempts = record.get("attempts", 0)
        last_attempt = record.get("last_attempt")
        
        if attempts >= 5:
            # Check if within 15 minutes
            now = datetime.now(timezone.utc)
            # Make sure last_attempt is timezone aware or naive matching
            if last_attempt.tzinfo is None:
                last_attempt = last_attempt.replace(tzinfo=timezone.utc)
                
            elapsed = now - last_attempt
            if elapsed < timedelta(minutes=15):
                wait_time = 15 - int(elapsed.total_seconds() / 60)
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=f"Too many failed login attempts. Account locked. Please try again after {wait_time} minutes."
                )

async def increment_failed_logins(email: str, db) -> None:
    now = datetime.now(timezone.utc)
    email_key = email.lower().strip()
    
    await db["failed_logins"].update_one(
        {"email": email_key},
        {
            "$inc": {"attempts": 1},
            "$set": {"last_attempt": now}
        },
        upsert=True
    )

async def reset_failed_logins(email: str, db) -> None:
    await db["failed_logins"].delete_one({"email": email.lower().strip()})


@router.post("/register", response_model=Token, status_code=status.HTTP_201_CREATED)
async def register(user_in: UserCreate, db = Depends(get_db)):
    is_unique = await UserService.check_email_uniqueness(user_in.email)
    if not is_unique:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A user with this email address already exists."
        )
        
    user = await UserService.create_user(user_in)       
    token = create_access_token(subject=str(user["_id"]))
    return {"access_token": token, "token_type": "bearer"}


@router.post("/login", response_model=Token)
async def login(credentials: UserLogin, db = Depends(get_db)):
    email = credentials.email
    
    # 1. Rate Limiting verification
    await check_login_rate_limit(email, db)
    
    # 2. Authenticate User
    user = await UserService.get_user_by_email(email)
    if not user or not verify_password(credentials.password, user["password_hash"]):
        await increment_failed_logins(email, db)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email address or password."
        )
        
    # 3. Check if user is active
    if not user.get("is_active", True):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User account is inactive."
        )
        
    # 4. Successful Authentication tasks
    await reset_failed_logins(email, db)
    await UserService.update_last_login(str(user["_id"]))
    
    token = create_access_token(subject=str(user["_id"]))
    return {"access_token": token, "token_type": "bearer"}


@router.get("/me", response_model=UserOut)
async def read_me(current_user: dict = Depends(get_current_active_user)):
    return current_user
