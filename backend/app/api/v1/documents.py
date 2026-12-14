import os
import logging
from datetime import datetime, timezone
from typing import List
from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, status, UploadFile, File, BackgroundTasks
from fastapi.responses import FileResponse

from app.api.dependencies import get_db, get_current_active_user
from app.core.config import settings
from app.core.security import decode_access_token
from app.services.ingestion import ingestion_service
from app.services.vector_store import vector_store

logger = logging.getLogger(__name__)

router = APIRouter()

def ensure_utc(dt):
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)

@router.post("/upload", status_code=status.HTTP_201_CREATED)
async def upload_document(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    # Validate extension
    filename = file.filename
    ext = os.path.splitext(filename)[1].lower()
    if ext not in [".pdf", ".docx", ".pptx"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported file format. Please upload PDF, DOCX, or PPTX files."
        )

    # Generate document ID and record
    doc_id = ObjectId()
    
   
    file_bytes = await file.read()
    file_size = len(file_bytes)
    
    doc_record = {
        "_id": doc_id,
        "user_id": ObjectId(current_user["id"]),
        "filename": filename,
        "file_type": ext.replace(".", ""),
        "file_size": file_size,
        "total_pages": 0,
        "status": "processing",
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc)
    }

    # Save to MongoDB
    await db["documents"].insert_one(doc_record)

    # Queue background task for ingestion
    background_tasks.add_task(
        ingestion_service.ingest_document,
        doc_id=str(doc_id),
        file_bytes=file_bytes,
        filename=filename
    )

    return {
        "id": str(doc_id),
        "filename": filename,
        "file_type": doc_record["file_type"],
        "file_size": file_size,
        "total_pages": 0,
        "status": "processing",
        "created_at": ensure_utc(doc_record["created_at"])
    }


@router.get("/", response_model=List[dict])
async def list_documents(
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    docs = []
    cursor = db["documents"].find({"user_id": ObjectId(current_user["id"])}).sort("created_at", -1)
    async for doc in cursor:
        docs.append({
            "id": str(doc["_id"]),
            "filename": doc["filename"],
            "file_type": doc["file_type"],
            "file_size": doc["file_size"],
            "total_pages": doc.get("total_pages", 0),
            "status": doc["status"],
            "created_at": ensure_utc(doc.get("created_at"))
        })
    return docs


@router.get("/{doc_id}/pdf")
async def get_document_pdf(
    doc_id: str,
    token: str = None,
    db = Depends(get_db)
):
    # Handle JWT validation from query parameter (for native browser iframe viewing)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication token is required."
        )

    user_id = decode_access_token(token)
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token."
        )

    # Retrieve document from database
    try:
        doc = await db["documents"].find_one({
            "_id": ObjectId(doc_id),
            "user_id": ObjectId(user_id)
        })
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid document identifier format."
        )

    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found or access denied."
        )

    pdf_path = doc.get("pdf_storage_path")
    if not pdf_path:
        # Check standard upload location for pdf or original
        candidate_pdf = os.path.join(settings.UPLOAD_DIR, "pdf", f"{doc_id}.pdf")
        candidate_orig = os.path.join(settings.UPLOAD_DIR, "original", f"{doc_id}.pdf")
        if os.path.exists(candidate_pdf):
            pdf_path = candidate_pdf
        elif os.path.exists(candidate_orig):
            pdf_path = candidate_orig
        else:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="PDF representation not found."
            )
    else:
        # Handle both relative and absolute paths
        if not os.path.isabs(pdf_path):
            backend_root = os.path.dirname(settings.UPLOAD_DIR)
            pdf_path = os.path.join(backend_root, pdf_path)

        if not os.path.exists(pdf_path):
            candidate_pdf = os.path.join(settings.UPLOAD_DIR, "pdf", f"{doc_id}.pdf")
            if os.path.exists(candidate_pdf):
                pdf_path = candidate_pdf
            else:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="PDF representation not found."
                )

    return FileResponse(
        pdf_path,
        media_type="application/pdf",
        filename=doc["filename"],
        content_disposition_type="inline"
    )


@router.delete("/{doc_id}", status_code=status.HTTP_200_OK)
async def delete_document(
    doc_id: str,
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    # Verify owner
    try:
        doc = await db["documents"].find_one({
            "_id": ObjectId(doc_id),
            "user_id": ObjectId(current_user["id"])
        })
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid document identifier format."
        )

    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found or access denied."
        )

    # Delete Pinecone vectors
    try:
        filename = doc["filename"]
        total_chunks = doc.get("total_chunks", doc.get("total_pages", 0))
        vector_ids = [f"{filename}_{i}" for i in range(total_chunks)]
        
        if vector_ids:
            vector_store._ensure_initialized()
            if vector_store.index:
                # Run Pinecone delete in background thread
                import asyncio
                await asyncio.to_thread(vector_store.index.delete, ids=vector_ids)
    except Exception as e:
        logger.error(f"Failed to delete vectors from Pinecone for document {doc_id}: {e}")

    # Delete local files
    try:
        if doc.get("storage_path") and os.path.exists(doc["storage_path"]):
            os.remove(doc["storage_path"])
        if doc.get("pdf_storage_path") and os.path.exists(doc["pdf_storage_path"]):
            os.remove(doc["pdf_storage_path"])
    except Exception as e:
        logger.error(f"Failed to clean up files from storage for document {doc_id}: {e}")

    # Delete document record
    await db["documents"].delete_one({"_id": ObjectId(doc_id)})

    return {"detail": "Document deleted successfully."}
