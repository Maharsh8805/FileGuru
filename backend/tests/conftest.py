import pytest
from fastapi.testclient import TestClient
from pymongo import MongoClient
from app.core.config import settings

# Override config to use target test database
settings.DATABASE_NAME = "fileguru_test"
settings.JWT_SECRET = "testsecretkeytestsecretkey123"

@pytest.fixture(scope="session", autouse=True)
def mock_third_party_services():
    """Mock Pinecone and Gemini client integrations to prevent active network checks on boot."""
    from app.services.vector_store import vector_store
    from app.services.rag import rag_service
    
    vector_store.initialize = lambda: None
    vector_store._initialized = True
    rag_service.initialize = lambda: None
    rag_service._initialized = True

@pytest.fixture(scope="function", autouse=True)
def clean_test_db():
    """Clean MongoDB test database collections synchronously before and after each test function."""
    client = MongoClient(settings.MONGODB_URL)
    db = client[settings.DATABASE_NAME]
    
    db["users"].delete_many({})
    db["failed_logins"].delete_many({})
    
    yield db
    
    db["users"].delete_many({})
    db["failed_logins"].delete_many({})
    client.close()

@pytest.fixture(scope="function")
def client():
    """Yield a FastAPI TestClient session wrapping app routers."""
    from app.main import app
    with TestClient(app) as c:
        yield c
