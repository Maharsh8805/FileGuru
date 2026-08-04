# FileGuru: Document Intelligence Workspace

This workspace contains the implementation of **FileGuru**, a side-by-side RAG document reader and AI chat platform.

## Directory Structure
- `backend/`: FastAPI application code, database configuration, vector ingestion routines, and background task pipelines.
- `frontend/`: React + Vite client web app configured with Tailwind CSS v4.

## Getting Started

### Prerequisites
- MongoDB running locally at `mongodb://localhost:27017`
- A Pinecone Index with **384 dimensions** (metric: `cosine`)
- A Gemini API Key from Google AI Studio

### Run the Backend
1. Navigate to the backend folder:
   ```bash
   cd backend
   ```
2. Build your environment configuration by copying `.env.example` to `.env`:
   ```bash
   copy .env.example .env
   ```
3. Set your active Pinecone and Gemini credentials inside `.env`.
4. Create a virtual environment and start:
   ```bash
   python -m venv venv
   .\venv\Scripts\activate
   pip install -r requirements.txt
   uvicorn app.main:app --reload --port 8000
   ```

### Run the Frontend
1. Navigate to the frontend folder:
   ```bash
   cd frontend
   ```
2. Run the local dev server:
   ```bash
   npm run dev
   ```
3. The browser will open the portal at `http://localhost:5173`.

---

## Technical Notes

### 1. Document Parsing & Conversions
- DOCX and PPTX upload pipelines call a headless **LibreOffice** subprocess command on the host. This guarantees identical page mapping matching what users see.
- Parsed text splits are done strictly inside page ranges (chunks never straddle pages), which resolves exact citation indices.

### 2. Local Embedding Embedder
- Document embedding generation uses `SentenceTransformers` (`all-MiniLM-L6-v2`) locally on the backend.
- To avoid locking the FastAPI event loop thread, the encoder inferences run on background worker threads using `asyncio.to_thread`.

### 3. Citations Sync
- Citations are stored inside MongoDB message tables as small objects containing only `{ citation_id, document_id, page_number }`.
- Clicking a citation badge in the chat window triggers page changes in the native browser PDF reader utilizing hash tags (`#page=N`), avoiding heavy front-end library bundles.
