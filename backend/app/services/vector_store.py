import logging
from pinecone import Pinecone
from app.core.config import settings
from app.core.exceptions import ServiceUnavailableException

logger = logging.getLogger(__name__)

class VectorStore:
    def __init__(self):
        self.pc = None
        self.index = None
        self._initialized = False

    def initialize(self):
        if self._initialized:
            return
            
        try:
            logger.info("Initializing Pinecone client...")
            self.pc = Pinecone(api_key=settings.PINECONE_API_KEY)
            self.index = self.pc.Index(settings.PINECONE_INDEX_NAME)
            self._initialized = True
            logger.info("Pinecone initialized successfully.")
        except Exception as e:
            logger.error(f"Failed to initialize Pinecone: {e}")
            raise ServiceUnavailableException(f"Failed to connect to Pinecone: {str(e)}")

    def _ensure_initialized(self):
        if not self._initialized:
            self.initialize()

vector_store = VectorStore()
