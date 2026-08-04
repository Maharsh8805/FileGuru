import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.core.database import connect_to_mongo, close_mongo_connection, get_database
from app.core.exceptions import register_exception_handlers
from app.services.vector_store import vector_store
from app.services.rag import rag_service
from app.api.v1.auth import router as auth_router
from app.api.v1.documents import router as documents_router
from app.api.v1.chats import router as chats_router

# Setup Logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger(__name__)

async def setup_db_indexes():
    """Initialise MongoDB indexing rules for collection uniqueness and TTL lockouts."""
    db = get_database()
    if db is not None:
        try:
            logger.info("Setting up database indexes...")
            # User email uniqueness constraint index
            await db["users"].create_index("email", unique=True)
            
            # 15 minutes TTL expiry index for failed login lockouts
            await db["failed_logins"].create_index("last_attempt", expireAfterSeconds=900)
            logger.info("Database indexes configured successfully.")
        except Exception as e:
            logger.error(f"Failed to create database indexes: {e}")

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup lifecycles
    await connect_to_mongo()
    await setup_db_indexes()
    
    try:
        vector_store.initialize()
        rag_service.initialize()
    except Exception as e:
        logger.error(f"Failed to initialize third party clients on boot: {e}")
        
    yield
    
    # Shutdown lifecycles
    await close_mongo_connection()

app = FastAPI(
    title=settings.PROJECT_NAME,
    description="Backend Foundation and Authentication for FileGuru",
    version="1.0.0",
    lifespan=lifespan
)

# CORS configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restrict in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)

# Register custom exception handlers
register_exception_handlers(app)

# Register API routers
app.include_router(auth_router, prefix="/api/auth", tags=["Authentication"])
app.include_router(documents_router, prefix="/api/documents", tags=["Documents"])
app.include_router(chats_router, prefix="/api/chats", tags=["Chats"])

@app.get("/health", tags=["Health"])
async def health_check():
    return {"status": "healthy", "service": settings.PROJECT_NAME}
