import logging
from datetime import datetime, timezone
from typing import List, Optional
from bson import ObjectId
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException, status

from app.api.dependencies import get_db, get_current_active_user
from app.services.rag import rag_service

logger = logging.getLogger(__name__)

router = APIRouter()

def ensure_utc(dt):
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)

# --- Schemas ---
class ChatSessionCreate(BaseModel):
    document_ids: List[str] = Field(default_factory=list)

class ChatSessionTitleUpdate(BaseModel):
    title: str = Field(..., min_length=1)

class MessageCreate(BaseModel):
    content: str = Field(..., min_length=1)


@router.post("/", status_code=status.HTTP_201_CREATED)
async def create_chat_session(
    session_in: ChatSessionCreate,
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    session_id = ObjectId()
    doc_ids = session_in.document_ids   
                     
    # Generate auto-title from documents
    filenames = []
    for d_id in doc_ids:
        try:
            doc = await db["documents"].find_one({
                "_id": ObjectId(d_id),
                "user_id": ObjectId(current_user["id"])
            })
            if doc:
                filenames.append(doc["filename"])
        except Exception:
            continue
            
    if filenames:
        title = "Chat: " + ", ".join(filenames)[:45]
    else:
        title = "New Chat Session"
        
    session_doc = {
        "_id": session_id,
        "user_id": ObjectId(current_user["id"]),
        "title": title,
        "document_ids": doc_ids,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc)
    }

    await db["chat_sessions"].insert_one(session_doc)

    return {
        "id": str(session_id),
        "title": session_doc["title"],
        "document_ids": session_doc["document_ids"],
        "created_at": ensure_utc(session_doc["created_at"]),
        "updated_at": ensure_utc(session_doc["updated_at"])
    }


@router.get("/", response_model=List[dict])
async def list_chat_sessions(
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    sessions = []
    cursor = db["chat_sessions"].find({"user_id": ObjectId(current_user["id"])}).sort("updated_at", -1)
    async for s in cursor:
        sessions.append({
            "id": str(s["_id"]),
            "title": s["title"],
            "document_ids": s.get("document_ids", []),
            "created_at": ensure_utc(s["created_at"]),
            "updated_at": ensure_utc(s["updated_at"])
        })
    return sessions


@router.put("/{session_id}/title")
async def update_chat_session_title(
    session_id: str,
    title_update: ChatSessionTitleUpdate,
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    try:
        session = await db["chat_sessions"].find_one({
            "_id": ObjectId(session_id),
            "user_id": ObjectId(current_user["id"])
        })
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid session identifier format."
        )

    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Chat session not found or access denied."
        )

    await db["chat_sessions"].update_one(
        {"_id": ObjectId(session_id)},
        {"$set": {"title": title_update.title.strip(), "updated_at": datetime.now(timezone.utc)}}
    )

    return {"detail": "Chat session title updated successfully."}


@router.get("/{session_id}/messages", response_model=List[dict])
async def list_chat_messages(
    session_id: str,
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    # Verify ownership
    try:
        session = await db["chat_sessions"].find_one({
            "_id": ObjectId(session_id),
            "user_id": ObjectId(current_user["id"])
        })
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid session identifier format."
        )

    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Chat session not found or access denied."
        )

    messages = []
    cursor = db["messages"].find({"session_id": ObjectId(session_id)}).sort("created_at", 1)
    async for msg in cursor:
        messages.append({
            "id": str(msg["_id"]),
            "session_id": str(msg["session_id"]),
            "role": msg["role"],
            "content": msg["content"],
            "citations": msg.get("citations", []),
            "created_at": ensure_utc(msg["created_at"])
        })
    return messages


async def prune_chat_messages(db, session_id: str):
    try:
        count = await db["messages"].count_documents({"session_id": ObjectId(session_id)})
        if count > 14:
            # Retrieve the oldest (count - 14) messages sorted by created_at ascending, and _id ascending as a tiebreaker
            cursor = db["messages"].find({"session_id": ObjectId(session_id)}).sort([("created_at", 1), ("_id", 1)]).limit(count - 14)
            old_msgs = await cursor.to_list(length=count - 14)
            old_ids = [msg["_id"] for msg in old_msgs]
            if old_ids:
                await db["messages"].delete_many({"_id": {"$in": old_ids}})
    except Exception as e:
        logger.error(f"Error pruning chat messages for session {session_id}: {e}", exc_info=True)


@router.post("/{session_id}/messages")
async def send_chat_message(
    session_id: str,
    message_in: MessageCreate,
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    # Verify session and load document context links
    try:
        session = await db["chat_sessions"].find_one({
            "_id": ObjectId(session_id),
            "user_id": ObjectId(current_user["id"])
        })
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid session identifier format."
        )

    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Chat session not found or access denied."
        )

    # 1. Save user query message to database
    user_msg_id = ObjectId()
    user_msg_doc = {
        "_id": user_msg_id,
        "session_id": ObjectId(session_id),
        "user_id": ObjectId(current_user["id"]),
        "role": "user",
        "content": message_in.content.strip(),
        "created_at": datetime.now(timezone.utc)
    }
    await db["messages"].insert_one(user_msg_doc)

    # 2. Trigger RAG flow using Gemini & Pinecone
    try:
        rag_res = await rag_service.generate_rag_response(
            query=message_in.content,
            document_ids=session.get("document_ids", []),
            session_id=session_id
        )
    except Exception as e:
        logger.error(f"Error executing RAG search pipeline: {e}", exc_info=True)
        # Save error message to provide user feedback
        rag_res = {
            "content": f"Sorry, I encountered an internal error while fetching context from your documents: {e}",
            "citations": []
        }

    # 3. Save assistant response to database
    assistant_msg_id = ObjectId()
    assistant_msg_doc = {
        "_id": assistant_msg_id,
        "session_id": ObjectId(session_id),
        "user_id": ObjectId(current_user["id"]),
        "role": "assistant",
        "content": rag_res["content"],
        "citations": rag_res["citations"],
        "created_at": datetime.now(timezone.utc)
    }
    await db["messages"].insert_one(assistant_msg_doc)

    # 4. Prune chat memory so that we store exactly the last 14 messages
    await prune_chat_messages(db, session_id)

    # 5. Update the chat session timestamp
    await db["chat_sessions"].update_one(
        {"_id": ObjectId(session_id)},
        {"$set": {"updated_at": datetime.now(timezone.utc)}}
    )

    return {
        "id": str(assistant_msg_id),
        "session_id": str(session_id),
        "role": "assistant",
        "content": assistant_msg_doc["content"],
        "citations": assistant_msg_doc["citations"],
        "created_at": ensure_utc(assistant_msg_doc["created_at"])
    }


@router.post("/{session_id}/initial-greeting")
async def get_initial_greeting(
    session_id: str,
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    try:
        session = await db["chat_sessions"].find_one({
            "_id": ObjectId(session_id),
            "user_id": ObjectId(current_user["id"])
        })
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid session identifier format."
        )

    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Chat session not found or access denied."
        )

    greeting = await rag_service.generate_initial_greeting(
        document_ids=session.get("document_ids", [])
    )
    return greeting


@router.delete("/{session_id}", status_code=status.HTTP_200_OK)
async def delete_chat_session(
    session_id: str,
    current_user: dict = Depends(get_current_active_user),
    db = Depends(get_db)
):
    try:
        session = await db["chat_sessions"].find_one({
            "_id": ObjectId(session_id),
            "user_id": ObjectId(current_user["id"])
        })
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid session identifier format."
        )

    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Chat session not found or access denied."
        )

    # Delete all messages associated with this session
    await db["messages"].delete_many({"session_id": ObjectId(session_id)})

    # Delete the session itself
    await db["chat_sessions"].delete_one({"_id": ObjectId(session_id)})

    return {"detail": "Chat session and all associated messages deleted successfully."}

