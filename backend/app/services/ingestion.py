import os
import shutil
import logging
import asyncio
import subprocess
from datetime import datetime, timezone
from typing import List, Dict, Any
from bson import ObjectId
import fitz  # PyMuPDF
import docx
from pptx import Presentation
from sentence_transformers import SentenceTransformer

from app.core.config import settings
from app.core.database import get_database
from app.services.vector_store import vector_store

logger = logging.getLogger(__name__)

_embedding_model = None

def get_embedding_model() -> SentenceTransformer:
    global _embedding_model
    if _embedding_model is None:
        logger.info("Loading SentenceTransformer model 'all-MiniLM-L6-v2'...")
        _embedding_model = SentenceTransformer("all-MiniLM-L6-v2", device="cpu")
        logger.info("SentenceTransformer model loaded successfully.")
    return _embedding_model

def get_embedding_sync(text: str) -> List[float]:
    model = get_embedding_model()
    
    embedding = model.encode(text)
    return embedding.tolist()

async def get_embedding_async(text: str) -> List[float]:
    # Run the CPU-bound encoder in a background thread to prevent blocking event loop
    return await asyncio.to_thread(get_embedding_sync, text)


def chunk_text(text: str, max_limit: int = 1000) -> List[str]:
    if not text:
        return []
    chunks = []
    for i in range(0, len(text), max_limit):
        chunk = text[i:i+max_limit].strip()
        if chunk:
            chunks.append(chunk)
    return chunks


class IngestionService:
    def __init__(self):
        # Create storage directories
        self.original_dir = os.path.join(settings.UPLOAD_DIR, "original")
        self.pdf_dir = os.path.join(settings.UPLOAD_DIR, "pdf")
        os.makedirs(self.original_dir, exist_ok=True)
        os.makedirs(self.pdf_dir, exist_ok=True)

    def convert_to_pdf_libreoffice(self, input_path: str, out_dir: str) -> str:
        """Attempts to use LibreOffice to convert DOCX/PPTX to PDF."""
        common_paths = [
            "soffice",
            r"C:\Program Files\LibreOffice\program\soffice.exe",
            r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        ]
        
        soffice_path = "soffice"
        for path in common_paths:
            if path == "soffice" or os.path.exists(path):
                soffice_path = path
                break
                
        cmd = [
            soffice_path,
            "--headless",
            "--convert-to", "pdf",
            "--outdir", out_dir,
            input_path
        ]
        
        logger.info(f"Running LibreOffice conversion command: {' '.join(cmd)}")
        result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True, timeout=60)
        logger.info(f"LibreOffice conversion output: {result.stdout}")
        
        base_name = os.path.splitext(os.path.basename(input_path))[0]
        pdf_path = os.path.join(out_dir, f"{base_name}.pdf")
        if os.path.exists(pdf_path):
            return pdf_path
        raise FileNotFoundError(f"LibreOffice succeeded but PDF was not found at {pdf_path}")

    def parse_docx_fallback(self, docx_path: str) -> List[Dict[str, Any]]:
        """Parses DOCX text directly and splits it into virtual pages (~1500 chars each)."""
        doc = docx.Document(docx_path)
        pages = []
        current_text = []
        current_len = 0
        page_num = 1
        
        for para in doc.paragraphs:
            text = para.text.strip()
            if not text:
                continue
            current_text.append(text)
            current_len += len(text)
            if current_len >= 1500:
                pages.append({
                    "page_number": page_num,
                    "text": "\n".join(current_text)
                })
                page_num += 1
                current_text = []
                current_len = 0
                
        if current_text:
            pages.append({
                "page_number": page_num,
                "text": "\n".join(current_text)
            })
            
        return pages

    def parse_pptx_fallback(self, pptx_path: str) -> List[Dict[str, Any]]:
        """Parses PPTX text directly slide-by-slide."""
        prs = Presentation(pptx_path)
        pages = []
        for i, slide in enumerate(prs.slides):
            slide_text = []
            for shape in slide.shapes:
                if hasattr(shape, "text") and shape.text.strip():
                    slide_text.append(shape.text.strip())
            
            pages.append({
                "page_number": i + 1,
                "text": "\n".join(slide_text)
            })
        return pages

    def create_pdf_from_text_pages(self, pages: List[Dict[str, Any]], out_pdf_path: str) -> None:
        """Generates a basic PDF from text chunks using PyMuPDF for layout-less documents when LibreOffice is missing."""
        doc = fitz.open()
        for page_data in pages:
            page = doc.new_page()
            rect = fitz.Rect(50, 50, 550, 750)
            page.insert_textbox(rect, page_data["text"], fontsize=10)
        doc.save(out_pdf_path)
        doc.close()

    async def ingest_document(self, doc_id: str, file_bytes: bytes, filename: str):
        """Asynchronously parses, embeds, and indexes a document."""
        db = get_database()
        if db is None:
            from app.core.database import connect_to_mongo
            await connect_to_mongo()
            db = get_database()
        if db is None:
            logger.error("Database unavailable during ingestion task.")
            return

        doc_obj_id = ObjectId(doc_id)
        
        try:
            # Step 1: Save original file
            ext = os.path.splitext(filename)[1].lower()
            original_path = os.path.join(self.original_dir, f"{doc_id}{ext}")
            with open(original_path, "wb") as f:
                f.write(file_bytes)
            
            pdf_path = os.path.join(self.pdf_dir, f"{doc_id}.pdf")
            pages_data: List[Dict[str, Any]] = []
            
            # Step 2: Handle file conversion & page parsing
            if ext == ".pdf":
                shutil.copy(original_path, pdf_path)
                # Parse pages
                doc = fitz.open(pdf_path)
                for i in range(len(doc)):
                    pages_data.append({
                        "page_number": i + 1,
                        "text": doc[i].get_text()
                    })
                doc.close()
                
            elif ext in [".docx", ".pptx"]:
                # Attempt LibreOffice conversion
                try:
                    logger.info("Attempting LibreOffice PDF conversion...")
                    converted_pdf = self.convert_to_pdf_libreoffice(original_path, self.pdf_dir)
                    # Rename converted PDF to doc_id.pdf
                    shutil.move(converted_pdf, pdf_path)
                    
                    # Parse pages from converted PDF
                    doc = fitz.open(pdf_path)
                    for i in range(len(doc)):
                        pages_data.append({
                            "page_number": i + 1,
                            "text": doc[i].get_text()
                        })
                    doc.close()
                except Exception as convert_err:
                    logger.warning(f"LibreOffice conversion failed or not installed: {convert_err}. Falling back to direct parsing.")
                    # Fallback direct parsing
                    if ext == ".docx":
                        pages_data = self.parse_docx_fallback(original_path)
                    else:
                        pages_data = self.parse_pptx_fallback(original_path)
                        
                    # Generate a fallback PDF so side-by-side view works with direct text
                    self.create_pdf_from_text_pages(pages_data, pdf_path)

            # Store file paths immediately so PDF viewing is available
            await db["documents"].update_one(
                {"_id": doc_obj_id},
                {
                    "$set": {
                        "storage_path": original_path,
                        "pdf_storage_path": pdf_path,
                        "total_pages": len(pages_data),
                        "updated_at": datetime.now(timezone.utc)
                    }
                }
            )

            # Step 3: Embed text and ingest to database & Pinecone
            total_pages = len(pages_data)
            logger.info(f"Indexing {total_pages} pages for document {filename}...")

            # Fetch document record to retrieve user_id
            doc_record = await db["documents"].find_one({"_id": doc_obj_id})
            user_id = str(doc_record.get("user_id", "")) if doc_record else ""

            # Save chunks to Pinecone
            vectors_to_upsert = []
            overall_chunk_index = 0

            for page in pages_data:
                page_num = page["page_number"]
                page_text = page["text"].strip()
                
                # Split page text into chunks of at most 1000 characters
                text_chunks = chunk_text(page_text, max_limit=1000)
                
                for chunk in text_chunks:
                    # Generate embedding asynchronously (runs on background thread pool)
                    vector = await get_embedding_async(chunk)
                    
                    # Format for Pinecone
                    vector_id = f"{filename}_{overall_chunk_index}"
                    vectors_to_upsert.append((
                        vector_id,
                        vector,
                        {
                            "file_id": filename,
                            "file_name": filename,
                            "source": filename,
                            "text": chunk,
                            "user_id": user_id,
                            "document_id": doc_id,
                            "page_number": page_num
                        }
                    ))
                    overall_chunk_index += 1

            # Ingest vectors to Pinecone
            if vectors_to_upsert:
                # Ensure Pinecone client is initialized
                vector_store._ensure_initialized()
                if vector_store.index:
                    # Upsert in chunks of 100 vectors to avoid size issues
                    for j in range(0, len(vectors_to_upsert), 100):
                        batch = vectors_to_upsert[j:j+100]
                        vector_store.index.upsert(vectors=batch)
                else:
                    logger.error("Pinecone index is not initialized. Vectors skipped.")
                    raise RuntimeError("Pinecone index unavailable.")

            # Update document status to completed
            await db["documents"].update_one(
                {"_id": doc_obj_id},
                {
                    "$set": {
                        "status": "completed",
                        "total_pages": total_pages,
                        "total_chunks": overall_chunk_index,
                        "storage_path": original_path,
                        "pdf_storage_path": pdf_path,
                        "updated_at": datetime.now(timezone.utc)
                    }
                }
            )
            logger.info(f"Document {filename} processed and ingested successfully.")

        except Exception as e:
            logger.error(f"Failed to ingest document {filename}: {e}", exc_info=True)
            # Update status to failed
            await db["documents"].update_one(
                {"_id": doc_obj_id},
                {
                    "$set": {
                        "status": "failed",
                        "error_message": str(e),
                        "updated_at": datetime.now(timezone.utc)
                    }
                }
            )

ingestion_service = IngestionService()
