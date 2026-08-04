import re
import logging
import asyncio
import google.generativeai as genai
from typing import List, Dict, Any
from bson import ObjectId

from app.core.config import settings
from app.core.database import get_database
from app.core.exceptions import ServiceUnavailableException
from app.services.vector_store import vector_store
from app.services.ingestion import get_embedding_async

logger = logging.getLogger(__name__)

class RAGService:
    def __init__(self):
        self._initialized = False

    def initialize(self):
        if self._initialized:
            return
        try:
            logger.info("Initializing Gemini API client...")
            genai.configure(api_key=settings.GEMINI_API_KEY)
            self._initialized = True
            logger.info("Gemini API client initialized successfully.")
        except Exception as e:
            logger.error(f"Failed to initialize Gemini SDK: {e}")
            raise ServiceUnavailableException(f"Failed to configure Gemini SDK: {str(e)}")

    def _ensure_initialized(self):
        if not self._initialized:
            self.initialize()

    async def generate_rag_response(self, query: str, document_ids: List[str], session_id: str = None) -> Dict[str, Any]:
        """Runs the complete RAG pipeline: embeds query, searches vectors, builds prompt, generates response, and extracts citations."""
        db = get_database()
        if db is None:
            raise ServiceUnavailableException("Database connection is offline.")

        if not document_ids:
            return {
                "content": "No documents are selected for this chat. Please select at least one document to start questioning.",
                "citations": []
            }

        self._ensure_initialized()

        # Step 1: Embed Query
        logger.info(f"Embedding query: {query}")
        query_vector = await get_embedding_async(query)

        # Step 2: Query Pinecone with document ID filtering
        vector_store._ensure_initialized()
        if not vector_store.index:
            raise ServiceUnavailableException("Pinecone index connection is offline.")

        logger.info(f"Querying Pinecone for docs: {document_ids}")
        # Build filter query for Pinecone      
        pinecone_filter = {
            "document_id": {"$in": document_ids}
        }
        
        # Run synchronous Pinecone query in a thread to keep FastAPI event loop free
        query_results = await asyncio.to_thread(
            vector_store.index.query,
            vector=query_vector,
            top_k=5,
            filter=pinecone_filter,
            include_metadata=True
        )

        matches = query_results.get("matches", [])
        if not matches:
            return {
                "content": "I couldn't find any relevant sections in the selected documents to answer your question.",
                "citations": []
            }

        # Step 3: Fetch text chunks and construct Gemini system prompt
        context_blocks = []
        citation_map = {}  # Map (doc_id, page_number) -> citation_id (1-based)
        citation_list = []

        for match in matches:
            metadata = match.get("metadata", {})
            doc_id = metadata.get("document_id")
            page_number = int(metadata.get("page_number", 1))
            page_text = metadata.get("text")
            filename = metadata.get("file_name", "Unknown Document")

            if not doc_id or not page_text:
                continue

            # Register unique citation reference
            key = (doc_id, page_number)
            if key not in citation_map:
                cid = len(citation_map) + 1
                citation_map[key] = cid
                citation_list.append({
                    "citation_id": cid,
                    "document_id": doc_id,
                    "page_number": page_number,
                    "filename": filename
                })
            else:
                cid = citation_map[key]

            context_blocks.append(
                f"Source [{cid}]: Document '{filename}' Page {page_number}\nContent:\n{page_text}"
            )

        if not context_blocks:
            return {
                "content": "No content could be retrieved from the matching pages of the selected documents.",
                "citations": []
            }

        # Retrieve conversation history (Chat Memory) if session_id is provided
        history_str = ""
        if session_id:
            try:
                # Retrieve the last 14 messages (excluding the current user query which is already inserted,
                # so we skip 1 since we query sorted descending)
                cursor = db["messages"].find({"session_id": ObjectId(session_id)}).sort("created_at", -1).skip(1).limit(14)
                history_msgs = await cursor.to_list(length=14)
                history_msgs.reverse()
                
                history_blocks = []
                for msg in history_msgs:
                    role_label = "User" if msg.get("role") == "user" else "Assistant"
                    history_blocks.append(f"{role_label}: {msg.get('content')}")
                history_str = "\n".join(history_blocks)
            except Exception as e:
                logger.error(f"Failed to retrieve chat history for session {session_id}: {e}")

        context_str = "\n\n".join(context_blocks)
        system_prompt = (
            "You are FileGuru, a professional document intelligence assistant.\n"
            "Your task is to answer the user's question based strictly on the provided context sources.\n"
            "You also have access to the recent conversation history (Chat Memory) to understand context or answer questions about the chat itself.\n\n"
            "Follow these rules:\n"
            "1. If the user's question is about the conversation history itself (e.g., 'What was my last question?', 'summarize our chat so far'), answer it directly using the provided CHAT MEMORY.\n"
            "2. For questions about the document content, base your answer strictly on the provided CONTEXT. Incorporate inline citations directly in your response text to support your facts (e.g., 'The system allows document ingestion [1].' or 'This is discussed on page 5 [2].').\n"
            "3. The citation numbers MUST correspond EXACTLY to the Source [N] indices provided in the context.\n"
            "4. If the question is about the documents and the context does not contain enough information to answer, state that you don't have enough information in the documents to answer.\n"
            "5. Maintain a professional, clear, and comprehensive tone.\n\n"
            f"--- CHAT MEMORY / HISTORY ---\n{history_str if history_str else 'No prior conversation history.'}\n--- END CHAT MEMORY ---\n\n"
            f"--- CONTEXT ---\n{context_str}\n--- END CONTEXT ---"
        )

        # Step 4: Generate response from Google Gemini model
        logger.info("Generating response from Gemini...")
        model = genai.GenerativeModel(settings.GEMINI_MODEL)
        response = await asyncio.to_thread(
            model.generate_content,
            contents=[system_prompt, f"User Question: {query}"]
        )
        answer_text = response.text.strip()
        logger.info("Gemini response completed.")

        # Step 5: Parse citations that were actually referenced in the output text
        referenced_cids = set()
        for match in re.finditer(r"\[(\d+)\]", answer_text):
            referenced_cids.add(int(match.group(1)))

        final_citations = []
        for cit in citation_list:
            if cit["citation_id"] in referenced_cids:
                final_citations.append(cit)

        return {
            "content": answer_text,
            "citations": final_citations
        }

    async def generate_initial_greeting(self, document_ids: List[str]) -> Dict[str, Any]:
        """Generates a comprehensive, detailed summary and 5 suggested questions from the selected document(s) content using Gemini in a single API call."""
        db = get_database()
        if db is None:
            raise ServiceUnavailableException("Database connection is offline.")

        if not document_ids:
            return {
                "summary": "No documents are selected.",
                "questions": []
            }

        self._ensure_initialized()

        # Retrieve content from multiple pages of each document for a richer summary
        chunks_text = []
        for doc_id in document_ids:
            doc_meta = await db["documents"].find_one({"_id": ObjectId(doc_id)})
            filename = doc_meta.get("filename", "Unknown") if doc_meta else "Unknown"
            total_pages = doc_meta.get("total_pages", 1) if doc_meta else 1

            # Fetch up to 6 pages spread across the document for comprehensive coverage
            pages_to_fetch = [1, 2, 3]
            if total_pages > 6:
                # Also grab a middle page and near-end pages for broader coverage
                mid = total_pages // 2
                pages_to_fetch.extend([mid, total_pages - 1, total_pages])
            elif total_pages > 3:
                pages_to_fetch.extend(range(4, total_pages + 1))

            # De-duplicate and sort
            pages_to_fetch = sorted(set(p for p in pages_to_fetch if 1 <= p <= total_pages))

            doc_chunks = {}
            try:
                vector_store._ensure_initialized()
                if vector_store.index:
                    pinecone_filter = {
                        "document_id": doc_id,
                        "page_number": {"$in": pages_to_fetch}
                    }
                    embedding = await get_embedding_async("dummy")
                    dummy_vector = [0.0] * len(embedding)
                    query_results = await asyncio.to_thread(
                        vector_store.index.query,
                        vector=dummy_vector,
                        top_k=50,
                        filter=pinecone_filter,
                        include_metadata=True
                    )
                    for match in query_results.get("matches", []):
                        meta = match.get("metadata", {})
                        p_num = int(meta.get("page_number", 1))
                        p_text = meta.get("text", "")
                        if p_text:
                            if p_num not in doc_chunks:
                                doc_chunks[p_num] = []
                            doc_chunks[p_num].append(p_text)
            except Exception as e:
                logger.error(f"Failed to fetch document pages from Pinecone for {filename}: {e}")

            doc_chunks_list = []
            for p_num in sorted(doc_chunks.keys()):
                combined_text = "\n".join(doc_chunks[p_num])
                doc_chunks_list.append(f"[Page {p_num}]\n{combined_text}")

            if doc_chunks_list:
                chunks_text.append(f"=== Document: {filename} ({total_pages} pages) ===\n" + "\n\n".join(doc_chunks_list))

        # Fallback: if no chunks were found from structured page retrieval, query Pinecone
        if not chunks_text:
            try:
                vector_store._ensure_initialized()
                if vector_store.index:
                    pinecone_filter = {
                        "document_id": {"$in": document_ids}
                    }
                    embedding = await get_embedding_async("dummy")
                    dummy_vector = [0.0] * len(embedding)
                    query_results = await asyncio.to_thread(
                        vector_store.index.query,
                        vector=dummy_vector,
                        top_k=5,
                        filter=pinecone_filter,
                        include_metadata=True
                    )
                    for match in query_results.get("matches", []):
                        meta = match.get("metadata", {})
                        p_text = meta.get("text", "")
                        if p_text:
                            chunks_text.append(p_text)
            except Exception as e:
                logger.error(f"Fallback Pinecone query failed: {e}")

        context_snippet = "\n\n".join(chunks_text)[:120000]

        # Call Gemini to generate a comprehensive summary and suggested questions
        system_prompt = (
            "You are FileGuru, a professional document intelligence assistant.\n"
            "Analyze the provided document content and generate a comprehensive summary for EACH document, along with exactly 5 suggested questions.\n\n"
            "You MUST return a JSON object with this exact structure:\n"
            "{\n"
            '  "documents": [\n'
            "    {\n"
            '      "filename": "exact filename of the document",\n'
            '      "bullets": [\n'
            '        "bullet point summarizing type, purpose, and main subject matter",\n'
            '        "bullet point summarizing key findings, arguments, or instructions",\n'
            '        "bullet point listing key topics & sections covered",\n'
            '        "bullet point noting target audience, disclaimers, or restrictions"\n'
            "      ]\n"
            "    }\n"
            "  ],\n"
            '  "questions": [\n'
            '    "suggested question 1",\n'
            '    "suggested question 2",\n'
            '    "suggested question 3",\n'
            '    "suggested question 4",\n'
            '    "suggested question 5"\n'
            "  ]\n"
            "}\n\n"
            "Ensure that EVERY document provided in the content section is included in the 'documents' list. Do not combine them, and do not omit any document.\n\n"
            f"--- DOCUMENT CONTENT ---\n{context_snippet}\n--- END DOCUMENT CONTENT ---"
        )

        model = genai.GenerativeModel(settings.GEMINI_MODEL)
        try:
            # Request structured JSON
            response = await asyncio.to_thread(
                model.generate_content,
                contents=[system_prompt],
                generation_config={"response_mime_type": "application/json"}
            )
            import json
            data = json.loads(response.text.strip())
            
            # Format summaries list into a single markdown string
            formatted_summaries = []
            for idx, doc_data in enumerate(data.get("documents", [])):
                filename = doc_data.get("filename", "Unknown Document")
                bullets = doc_data.get("bullets", [])
                
                # Format header and bullet points
                doc_summary = f"{idx + 1}. **{filename}**\n" + "\n".join(f"- {b}" for b in bullets)
                formatted_summaries.append(doc_summary)
                
            combined_summary = "\n\n".join(formatted_summaries)
            if not combined_summary:
                combined_summary = "This document covers general terms and concepts."

            return {
                "summary": combined_summary,
                "questions": data.get("questions", [
                    "What is the main topic of this document?",
                    "Extract the core findings and generate a structured summary.",
                    "List the top 5 key takeaways from this text.",
                    "What are the key terms and concepts defined in this document?",
                    "Generate 5 sample study/comprehension questions based on the content."
                ])
            }
        except Exception as err:
            logger.error(f"Failed to generate initial greeting using Gemini: {err}")
            raise ServiceUnavailableException(f"Failed to generate initial greeting: {str(err)}")

rag_service = RAGService()
