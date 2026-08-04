from datetime import datetime, timezone, timedelta
from fastapi import status
from app.core.security import create_access_token

def test_user_registration(client, clean_test_db):
    payload = {
        "email": "register@example.com",
        "password": "securepassword123",
        "full_name": "Test Register"
    }
    
    response = client.post("/api/auth/register", json=payload)
    assert response.status_code == status.HTTP_201_CREATED
    data = response.json()
    assert "access_token" in data
    assert data["token_type"] == "bearer"
    
    # Assert database entry exists
    user = clean_test_db["users"].find_one({"email": "register@example.com"})
    assert user is not None
    assert user["full_name"] == "Test Register"
    assert user["is_active"] is True

def test_duplicate_registration_failure(client, clean_test_db):
    payload = {
        "email": "duplicate@example.com",
        "password": "securepassword123",
        "full_name": "First User"
    }
    
    # First write
    client.post("/api/auth/register", json=payload)
    
    # Second write duplicate email
    response = client.post("/api/auth/register", json=payload)
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert "already exists" in response.json()["detail"]

def test_user_login_success(client, clean_test_db):
    # Register first
    reg_payload = {
        "email": "login@example.com",
        "password": "mypassword123",
        "full_name": "Login User"
    }
    client.post("/api/auth/register", json=reg_payload)
    
    login_payload = {
        "email": "login@example.com",
        "password": "mypassword123"
    }
    
    response = client.post("/api/auth/login", json=login_payload)
    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert "access_token" in data
    
    # Verify last_login has been updated in database
    user = clean_test_db["users"].find_one({"email": "login@example.com"})
    assert user["last_login"] is not None

def test_user_login_incorrect_password(client, clean_test_db):
    reg_payload = {
        "email": "badpass@example.com",
        "password": "correctpassword",
        "full_name": "Bad Pass User"
    }
    client.post("/api/auth/register", json=reg_payload)
    
    login_payload = {
        "email": "badpass@example.com",
        "password": "incorrectpassword"
    }
    
    response = client.post("/api/auth/login", json=login_payload)
    assert response.status_code == status.HTTP_401_UNAUTHORIZED
    assert "Incorrect" in response.json()["detail"]

def test_login_rate_limiting_lockout(client, clean_test_db):
    reg_payload = {
        "email": "lockout@example.com",
        "password": "correctpassword",
        "full_name": "Lockout User"
    }
    client.post("/api/auth/register", json=reg_payload)
    
    login_payload = {
        "email": "lockout@example.com",
        "password": "incorrectpassword"
    }
    
    # Perform 5 failed login attempts
    for _ in range(5):
        response = client.post("/api/auth/login", json=login_payload)
        assert response.status_code == status.HTTP_401_UNAUTHORIZED
        
    # 6th attempt should be blocked by rate limiter
    response = client.post("/api/auth/login", json=login_payload)
    assert response.status_code == status.HTTP_429_TOO_MANY_REQUESTS
    assert "locked" in response.json()["detail"]

def test_read_me_success(client, clean_test_db):
    reg_payload = {
        "email": "me@example.com",
        "password": "mypassword123",
        "full_name": "Me User"
    }
    reg_resp = client.post("/api/auth/register", json=reg_payload)
    token = reg_resp.json()["access_token"]
    
    headers = {"Authorization": f"Bearer {token}"}
    response = client.get("/api/auth/me", headers=headers)
    assert response.status_code == status.HTTP_200_OK
    data = response.json()
    assert data["email"] == "me@example.com"
    assert data["full_name"] == "Me User"
    assert "password_hash" not in data # Ensure password is never returned

def test_read_me_expired_token(client, clean_test_db):
    # Create an expired token (expires_delta = negative timedelta)
    expired_token = create_access_token(
        subject="60c72b2f9b1d8a2a4c8b4567",
        expires_delta=timedelta(minutes=-1)
    )
    
    headers = {"Authorization": f"Bearer {expired_token}"}
    response = client.get("/api/auth/me", headers=headers)
    assert response.status_code == status.HTTP_401_UNAUTHORIZED
    assert "expired" in response.json()["detail"]

def test_read_me_inactive_user(client, clean_test_db):
    reg_payload = {
        "email": "inactive@example.com",
        "password": "mypassword123",
        "full_name": "Inactive User"
    }
    reg_resp = client.post("/api/auth/register", json=reg_payload)
    token = reg_resp.json()["access_token"]
    
    # Mark inactive directly using the clean_test_db synchronous connection
    clean_test_db["users"].update_one(
        {"email": "inactive@example.com"},
        {"$set": {"is_active": False}}
    )
    
    headers = {"Authorization": f"Bearer {token}"}
    response = client.get("/api/auth/me", headers=headers)
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert "inactive" in response.json()["detail"]
