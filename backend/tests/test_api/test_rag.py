import pytest
from unittest.mock import MagicMock, patch
from bson import ObjectId
from datetime import datetime, timezone
from fastapi import status
from app.core.config import settings
from app.services.vector_store import vector_store
from app.services.ingestion import ingestion_service
import app.services.ingestion

# Setup mock embedding function to bypass loading the model
async def mock_get_embedding_async(text: str):
    return [0.1] * 384

# Apply the mock directly to the ingestion module
app.services.ingestion.get_embedding_async = mock_get_embedding_async

@pytest.fixture(scope="function", autouse=True)
def clean_rag_db(clean_test_db):
    """Additionally cleans documents, chunks, chat_sessions, and messages collections."""
    clean_test_db["documents"].delete_many({})
    clean_test_db["chunks"].delete_many({})
    clean_test_db["chat_sessions"].delete_many({})
    clean_test_db["messages"].delete_many({})
    
    # Reset vector store mock index
    vector_store.index = MagicMock()
    yield clean_test_db
    
    clean_test_db["documents"].delete_many({})
    clean_test_db["chunks"].delete_many({})
    clean_test_db["chat_sessions"].delete_many({})
    clean_test_db["messages"].delete_many({})

def get_auth_headers(client, email="raguser@example.com"):
    # Register and login to get auth token headers
    reg_payload = {
        "email": email,
        "password": "ragpassword123",
        "full_name": "RAG User"
    }
    client.post("/api/auth/register", json=reg_payload)
    login_payload = {
        "email": email,
        "password": "ragpassword123"
    }
    resp = client.post("/api/auth/login", json=login_payload)
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}

@patch("app.services.ingestion.fitz.open")
def test_document_upload_and_ingestion(mock_fitz_open, client, clean_rag_db):
    headers = get_auth_headers(client)
    
    # Mock fitz document structure
    mock_doc = MagicMock()
    mock_page = MagicMock()
    mock_page.get_text.return_value = ("A" * 1000) + ("B" * 1000) + ("C" * 500)
    mock_doc.__len__.return_value = 1
    mock_doc.__getitem__.return_value = mock_page
    mock_fitz_open.return_value = mock_doc
    
    # Test upload endpoint
    file_content = b"Mock PDF Content"
    from io import BytesIO
    files = {"file": ("test_doc.pdf", BytesIO(file_content), "application/pdf")}
    
    response = client.post("/api/documents/upload", files=files, headers=headers)
    assert response.status_code == status.HTTP_201_CREATED
    data = response.json()
    doc_id = data["id"]
    assert data["filename"] == "test_doc.pdf"
    assert data["status"] == "processing"
    
    # Verify the document gets completed and pages are ingested in database
    doc = clean_rag_db["documents"].find_one({"_id": ObjectId(doc_id)})
    assert doc is not None
    assert doc["status"] == "completed"
    assert doc["total_pages"] == 1
    assert doc["total_chunks"] == 3
    
    # Verify NO chunks were inserted in MongoDB
    chunks = list(clean_rag_db["chunks"].find({"document_id": ObjectId(doc_id)}))
    assert len(chunks) == 0
    
    # Verify Pinecone upsert was called
    assert vector_store.index.upsert.called
    upsert_args = vector_store.index.upsert.call_args[1]
    vectors = upsert_args["vectors"]
    assert len(vectors) == 3
    assert vectors[0][0] == "test_doc.pdf_0"
    assert vectors[1][0] == "test_doc.pdf_1"
    assert vectors[2][0] == "test_doc.pdf_2"
    
    # Verify user object mapping is correct
    user = clean_rag_db["users"].find_one({"email": "raguser@example.com"})
    assert user is not None
    user_id_str = str(user["_id"])
    
    metadata = vectors[0][2]
    assert metadata["file_id"] == "test_doc.pdf"
    assert metadata["file_name"] == "test_doc.pdf"
    assert metadata["source"] == "test_doc.pdf"
    assert metadata["text"] == "A" * 1000
    assert metadata["user_id"] == user_id_str
    assert metadata["document_id"] == doc_id
    assert metadata["page_number"] == 1

    assert vectors[1][2]["text"] == "B" * 1000
    assert vectors[2][2]["text"] == "C" * 500

@patch("google.generativeai.GenerativeModel")
def test_rag_query_pipeline(mock_gen_model_class, client, clean_rag_db):
    headers = get_auth_headers(client)
    
    # Setup mock document and chunks directly in DB
    user = clean_rag_db["users"].find_one({"email": "raguser@example.com"})
    user_id = user["_id"]
    
    doc_id = ObjectId()
    doc_doc = {
        "_id": doc_id,
        "user_id": user_id,
        "filename": "knowledge.pdf",
        "file_type": "pdf",
        "file_size": 1000,
        "total_pages": 1,
        "status": "completed",
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc)
    }
    clean_rag_db["documents"].insert_one(doc_doc)
    
    # Mock Pinecone query results
    mock_index = vector_store.index
    mock_index.query.return_value = {
        "matches": [
            {
                "id": "knowledge.pdf_0",
                "score": 0.9,
                "metadata": {
                    "document_id": str(doc_id),
                    "page_number": 1,
                    "text": "The secret key to fileguru RAG pipeline is 42-XYZ.",
                    "file_name": "knowledge.pdf"
                }
            }
        ]
    }
    
    # Mock Gemini model response
    mock_response = MagicMock()
    mock_response.text = "Based on the provided document, the secret key is 42-XYZ [1]."
    mock_gen_model = MagicMock()
    mock_gen_model.generate_content.return_value = mock_response
    mock_gen_model_class.return_value = mock_gen_model
    
    # Create chat session
    chat_session_payload = {
        "document_ids": [str(doc_id)]
    }
    chat_resp = client.post("/api/chats/", json=chat_session_payload, headers=headers)
    assert chat_resp.status_code == status.HTTP_201_CREATED
    session_id = chat_resp.json()["id"]
    
    # Send query message
    msg_payload = {
        "content": "What is the secret key to the RAG pipeline?"
    }
    msg_resp = client.post(f"/api/chats/{session_id}/messages", json=msg_payload, headers=headers)
    assert msg_resp.status_code == status.HTTP_200_OK
    msg_data = msg_resp.json()
    
    # Assert response details
    assert "42-XYZ" in msg_data["content"]
    assert len(msg_data["citations"]) == 1
    assert msg_data["citations"][0]["citation_id"] == 1
    assert msg_data["citations"][0]["filename"] == "knowledge.pdf"
    assert msg_data["citations"][0]["page_number"] == 1
    
    # Check messages are persisted in DB
    stored_msgs = list(clean_rag_db["messages"].find({"session_id": ObjectId(session_id)}))
    assert len(stored_msgs) == 2 # User query + Assistant response
    user_msg = next(m for m in stored_msgs if m["role"] == "user")
    assistant_msg = next(m for m in stored_msgs if m["role"] == "assistant")
    assert user_msg["content"] == "What is the secret key to the RAG pipeline?"
    assert "42-XYZ" in assistant_msg["content"]
    assert len(assistant_msg["citations"]) == 1


@patch("google.generativeai.GenerativeModel")
def test_chat_memory_sliding_window(mock_gen_model_class, client, clean_rag_db):
    headers = get_auth_headers(client, email="memoryuser@example.com")
    
    # Setup mock document in DB
    user = clean_rag_db["users"].find_one({"email": "memoryuser@example.com"})
    user_id = user["_id"]
    
    doc_id = ObjectId()
    doc_doc = {
        "_id": doc_id,
        "user_id": user_id,
        "filename": "memory_test.pdf",
        "file_type": "pdf",
        "file_size": 1000,
        "total_pages": 1,
        "status": "completed",
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc)
    }
    clean_rag_db["documents"].insert_one(doc_doc)
    
    # Mock Pinecone query results
    mock_index = vector_store.index
    mock_index.query.return_value = {
        "matches": [
            {
                "id": "memory_test.pdf_0",
                "score": 0.9,
                "metadata": {
                    "document_id": str(doc_id),
                    "page_number": 1,
                    "text": "FileGuru memory content.",
                    "file_name": "memory_test.pdf"
                }
            }
        ]
    }
    
    # Mock Gemini response
    mock_response = MagicMock()
    mock_response.text = "Answer [1]."
    mock_gen_model = MagicMock()
    mock_gen_model.generate_content.return_value = mock_response
    mock_gen_model_class.return_value = mock_gen_model
    
    # Create chat session
    chat_session_payload = {
        "document_ids": [str(doc_id)]
    }
    chat_resp = client.post("/api/chats/", json=chat_session_payload, headers=headers)
    assert chat_resp.status_code == status.HTTP_201_CREATED
    session_id = chat_resp.json()["id"]
    
    # We want to send 10 messages (5 turns), verifying count in DB grows to 10
    for i in range(5):
        msg_payload = {"content": f"Message {i}"}
        resp = client.post(f"/api/chats/{session_id}/messages", json=msg_payload, headers=headers)
        assert resp.status_code == status.HTTP_200_OK

    stored_msgs = list(clean_rag_db["messages"].find({"session_id": ObjectId(session_id)}).sort("created_at", 1))
    assert len(stored_msgs) == 10
    
    # Now let's send another 5 turns (10 messages), making the total messages sent 20.
    # The database must prune so we keep exactly the last 14 messages (7 turns: 7 user + 7 assistant).
    for i in range(5, 10):
        msg_payload = {"content": f"Message {i}"}
        resp = client.post(f"/api/chats/{session_id}/messages", json=msg_payload, headers=headers)
        assert resp.status_code == status.HTTP_200_OK

    stored_msgs = list(clean_rag_db["messages"].find({"session_id": ObjectId(session_id)}).sort("created_at", 1))
    assert len(stored_msgs) == 14
    
    # The oldest remaining message content should be "Message 3" (since turns 0, 1, 2 were pruned)
    user_msgs = [m for m in stored_msgs if m["role"] == "user"]
    assert len(user_msgs) == 7
    assert user_msgs[0]["content"] == "Message 3"
    assert user_msgs[-1]["content"] == "Message 9"

