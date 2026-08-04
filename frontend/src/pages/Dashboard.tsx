import React, { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import { useAuth, API_URL } from '../context/AuthContext';
import { 
  FileText, MessageSquare, Send, Trash2,
  LogOut, Check,
  Folder, Upload, Search, Calendar, ArrowLeft, ChevronDown,
  Sparkles, Copy, ThumbsUp, ThumbsDown
} from 'lucide-react';

interface Document {
  id: string;
  filename: string;
  file_type: string;
  file_size: number;
  total_pages: number;
  status: string;
  created_at?: string;
}

interface ChatSession {
  id: string;
  title: string;
  document_ids: string[];
  created_at: string;
  updated_at: string;
}

interface Citation {
  citation_id: number;
  document_id: string;
  page_number: number;
  filename?: string;
}

interface Message {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  created_at: string;
}


// Helper to parse date string correctly, ensuring UTC fallback if no offset is present
const parseDate = (dateVal: string | Date | undefined): Date => {
  if (!dateVal) return new Date();
  if (dateVal instanceof Date) return dateVal;
  
  if (typeof dateVal === 'string' && dateVal.includes('T')) {
    // Check if it ends with Z or has an offset like +05:30, +0530, -05:00, etc.
    const hasTimezone = /Z|[+-]\d{2}:?\d{2}$/.test(dateVal);
    if (!hasTimezone) {
      return new Date(dateVal + 'Z');
    }
  }
  return new Date(dateVal);
};

// Helper to format file size in human-readable string
const formatFileSize = (bytes: number): string => {
  if (bytes === 0) return '0.00 KB';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

// Helper to format time label (e.g. 10:24 AM)
const formatTimeLabel = (created_at: string | Date | undefined): string => {
  if (!created_at) return '';
  const date = parseDate(created_at);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
};

// Helper to format full date (e.g. Jun 18, 2026)
const formatFullUploadDate = (created_at: string | Date | undefined): string => {
  if (!created_at) return 'Jun 18, 2026';
  const date = parseDate(created_at);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
};

export const Dashboard: React.FC = () => {
  const { user, logout } = useAuth();
  
  // App state
  const [documents, setDocuments] = useState<Document[]>([]);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  
  const [inputText, setInputText] = useState('');
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  
  // Viewer State
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [activePage, setActivePage] = useState<number>(1);
  const [refreshViewerKey, setRefreshViewerKey] = useState<number>(0);
  
  // Statuses
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  
  // Custom View State Redesign
  const [viewMode, setViewMode] = useState<'start' | 'documents' | 'workspace' | 'conversations' | 'documents_manager'>('start');
  const [searchQuery, setSearchQuery] = useState('');
  
  // Dynamic greeting/summary state
  const [initialSummary, setInitialSummary] = useState<string>('');
  const [initialQuestions, setInitialQuestions] = useState<string[]>([]);
  const [loadingGreeting, setLoadingGreeting] = useState(false);
  const [showDocDropdown, setShowDocDropdown] = useState(false);
  
  // Document filtering states
  const [showTypeDropdown, setShowTypeDropdown] = useState(false);
  const [showDateDropdown, setShowDateDropdown] = useState(false);
  const [selectedFileType, setSelectedFileType] = useState<string>('All');
  const [selectedDateRange, setSelectedDateRange] = useState<string>('All');
  const [sessionSearchQuery, setSessionSearchQuery] = useState('');
  
  // Custom states for view layout and sorting
  const [isGridView, setIsGridView] = useState(true);
  const [showSortDropdown, setShowSortDropdown] = useState(false);
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest' | 'az' | 'za'>('newest');


  
  // Resizable split panel state
  const [splitRatio, setSplitRatio] = useState(50); // percentage for left (chat) panel
  const [isDragging, setIsDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatBottomRef = useRef<HTMLDivElement>(null);

  // Drag-to-resize handlers
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const newRatio = (offsetX / rect.width) * 100;
      // Clamp between 25% and 75%
      setSplitRatio(Math.min(75, Math.max(25, newRatio)));
    };

    const handleMouseUp = () => {
      if (isDragging) {
        setIsDragging(false);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging]);

  // Load documents and sessions on startup
  useEffect(() => {
    fetchDocuments();
    fetchSessions();
  }, []);

  // Re-fetch documents when navigating back to start or documents views
  useEffect(() => {
    if (viewMode === 'start' || viewMode === 'documents' || viewMode === 'documents_manager') {
      fetchDocuments();
    }
  }, [viewMode]);

  // Fetch messages when active session changes
  useEffect(() => {
    if (activeSessionId) {
      fetchMessages(activeSessionId);
      // Auto-check the documents linked to this session
      const activeSession = sessions.find(s => s.id === activeSessionId);
      if (activeSession) {
        setSelectedDocIds(activeSession.document_ids);
      }
    } else {
      setMessages([]);
      setSelectedDocIds([]);
    }
  }, [activeSessionId, sessions]);

  // Fetch initial summary/greeting when workspace loads
  useEffect(() => {
    if (activeSessionId && viewMode === 'workspace') {
      fetchInitialGreeting(activeSessionId);
    } else {
      setInitialSummary('');
      setInitialQuestions([]);
    }
  }, [activeSessionId, viewMode]);

  // Scroll to bottom of chat
  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const fetchDocuments = async () => {
    try {
      const res = await axios.get(`${API_URL}/api/documents/`);
      setDocuments(res.data);
    } catch (err) {
      console.error('Failed to load documents:', err);
    }
  };

  const fetchSessions = async () => {
    try {
      const res = await axios.get(`${API_URL}/api/chats/`);
      setSessions(res.data);
      if (res.data.length > 0 && !activeSessionId) {
        setActiveSessionId(res.data[0].id);
      }
    } catch (err) {
      console.error('Failed to load sessions:', err);
    }
  };

  const fetchMessages = async (sid: string) => {
    try {
      setLoadingHistory(true);
      const res = await axios.get(`${API_URL}/api/chats/${sid}/messages`);
      setMessages(res.data);
    } catch (err) {
      console.error('Failed to load messages:', err);
    } finally {
      setLoadingHistory(false);
    }
  };

  const fetchInitialGreeting = async (sid: string) => {
    try {
      setLoadingGreeting(true);
      const res = await axios.post(`${API_URL}/api/chats/${sid}/initial-greeting`);
      setInitialSummary(res.data.summary);
      setInitialQuestions(res.data.questions);
    } catch (err) {
      console.error('Failed to load initial greeting summary:', err);
      // Default fallback
      setInitialSummary('This document contains detailed information to help you understand the topic.');
      setInitialQuestions([
        "What is the main topic of this document?",
        "Extract the core findings and generate a structured summary.",
        "List the top 5 key takeaways from this text.",
        "What are the key terms and concepts defined in this document?",
        "Generate 5 sample study/comprehension questions based on the content."
      ]);
    } finally {
      setLoadingGreeting(false);
    }
  };

  // Upload Document Ingest
  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);
    setUploading(true);
    setErrorMsg(null);

    try {
      await axios.post(`${API_URL}/api/documents/upload`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      // Switch to documents view AFTER upload succeeds
      setViewMode(viewMode === 'documents_manager' ? 'documents_manager' : 'documents');
      // Start polling for ingestion completion
      fetchDocuments();
      const interval = setInterval(async () => {
        const checkRes = await axios.get(`${API_URL}/api/documents/`);
        setDocuments(checkRes.data);
        const hasProcessing = checkRes.data.some((d: Document) => d.status === 'processing');
        if (!hasProcessing) {
          clearInterval(interval);
        }
      }, 3000);
    } catch (err: any) {
      setErrorMsg(err.response?.data?.detail || 'Failed to upload document.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };
  const handleDeleteDoc = async (docId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Are you sure you want to delete this document? This will remove all vector references.')) return;
    
    try {
      await axios.delete(`${API_URL}/api/documents/${docId}`);
      if (activeDocumentId === docId) {
        setActiveDocumentId(null);
      }
      // Remove from selected document lists
      setSelectedDocIds(prev => prev.filter(id => id !== docId));
      fetchDocuments();
    } catch (err) {
      console.error('Failed to delete document:', err);
    }
  };

  const handleDeleteSession = async (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Are you sure you want to delete this conversation? This will clear all chat messages.')) return;
    
    try {
      await axios.delete(`${API_URL}/api/chats/${sessionId}`);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
      }
      setSessions(prev => prev.filter(s => s.id !== sessionId));
    } catch (err) {
      console.error('Failed to delete conversation:', err);
    }
  };



  const handleStartConversationFromDocs = async () => {
    if (selectedDocIds.length === 0) return;
    try {
      const res = await axios.post(`${API_URL}/api/chats/`, { document_ids: selectedDocIds });
      setSessions(prev => {
        // Ensure no duplicate session gets added
        if (prev.some(s => s.id === res.data.id)) return prev;
        return [res.data, ...prev];
      });
      setActiveSessionId(res.data.id);
      
      // Auto-set the first selected document as active in viewer
      setActiveDocumentId(selectedDocIds[0]);
      setActivePage(1);
      
      // Switch view mode to workspace
      setViewMode('workspace');
    } catch (err) {
      console.error('Failed to start conversation:', err);
    }
  };

  const handleSendPromptDirect = async (prompt: string) => {
    if (sendingMessage) return;
    let currentSessionId = activeSessionId;
    if (!currentSessionId) {
      try {
        const sessionRes = await axios.post(`${API_URL}/api/chats/`, { document_ids: selectedDocIds });
        currentSessionId = sessionRes.data.id;
        setSessions(prev => [sessionRes.data, ...prev]);
        setActiveSessionId(currentSessionId);
      } catch (err) {
        console.error('Failed to auto-create session:', err);
        return;
      }
    }

    setSendingMessage(true);
    const tempUserMsg: Message = {
      id: Math.random().toString(),
      session_id: currentSessionId!,
      role: 'user',
      content: prompt,
      created_at: new Date().toISOString()
    };
    setMessages(prev => [...prev, tempUserMsg]);

    try {
      const res = await axios.post(`${API_URL}/api/chats/${currentSessionId}/messages`, { content: prompt });
      setMessages(prev => prev.filter(m => m.id !== tempUserMsg.id).concat([tempUserMsg, res.data]));
      fetchSessions();
    } catch (err) {
      console.error('Failed to run RAG response:', err);
      setErrorMsg('Failed to process message.');
    } finally {
      setSendingMessage(false);
    }
  };


  // Toggle selection of documents linked to this workspace
  const handleToggleDocSelect = (docId: string) => {
    setSelectedDocIds(prev => {
      const updated = prev.includes(docId) 
        ? prev.filter(id => id !== docId) 
        : [...prev, docId];
      
      // Update session document mapping in backend immediately if activeSessionId is present
      if (activeSessionId) {
        // Simple mock / updates are handled on new message or re-create
      }
      return updated;
    });
  };

  // Send RAG user query
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || sendingMessage) return;

    let currentSessionId = activeSessionId;
    
    // Create new session if none is selected
    if (!currentSessionId) {
      try {
        const sessionRes = await axios.post(`${API_URL}/api/chats/`, { document_ids: selectedDocIds });
        currentSessionId = sessionRes.data.id;
        setSessions(prev => [sessionRes.data, ...prev]);
        setActiveSessionId(currentSessionId);
      } catch (err) {
        console.error('Failed to auto-create session:', err);
        return;
      }
    }

    const query = inputText;
    setInputText('');
    setSendingMessage(true);
    
    // Add user message optimistically to UI
    const tempUserMsg: Message = {
      id: Math.random().toString(),
      session_id: currentSessionId!,
      role: 'user',
      content: query,
      created_at: new Date().toISOString()
    };
    setMessages(prev => [...prev, tempUserMsg]);

    try {
      const res = await axios.post(`${API_URL}/api/chats/${currentSessionId}/messages`, { content: query });
      
      // Update message list replacing the optimistic response
      setMessages(prev => prev.filter(m => m.id !== tempUserMsg.id).concat([tempUserMsg, res.data]));
      
      // Trigger a sync of session list to update automatic title generation
      fetchSessions();
    } catch (err) {
      console.error('Failed to run RAG response:', err);
      setErrorMsg('Failed to process message.');
    } finally {
      setSendingMessage(false);
    }
  };

  const parseInline = (text: string, citations: Citation[]) => {
    const tokens: React.ReactNode[] = [];
    let remaining = text;
    
    // Matches: **bold**, *italic*, `code`, and [1]
    const regex = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[(\d+)\])/g;
    
    let match;
    let lastIndex = 0;
    let keyCounter = 0;
    
    while ((match = regex.exec(remaining)) !== null) {
      const matchIndex = match.index;
      const matchStr = match[0];
      
      if (matchIndex > lastIndex) {
        tokens.push(remaining.substring(lastIndex, matchIndex));
      }
      
      if (match[2]) {
        tokens.push(<strong key={keyCounter++} className="font-bold text-gray-900">{match[2]}</strong>);
      } else if (match[3]) {
        tokens.push(<em key={keyCounter++} className="italic text-gray-800">{match[3]}</em>);
      } else if (match[4]) {
        tokens.push(<code key={keyCounter++} className="bg-gray-100 text-red-600 px-1.5 py-0.5 rounded font-mono text-xs border border-gray-200">{match[4]}</code>);
      } else if (match[5]) {
        const cid = parseInt(match[5], 10);
        const citation = citations.find(c => c.citation_id === cid);
        if (citation) {
          tokens.push(
            <button
              key={keyCounter++}
              type="button"
              onClick={() => handleCitationClick(citation)}
              className="mx-0.5 px-2 py-0.5 bg-blue-50 text-blue-600 border border-blue-100 hover:bg-blue-100 font-semibold text-xs rounded transition duration-150 inline-flex items-center cursor-pointer shadow-sm active:scale-95"
              title={`Click to open ${citation.filename || 'Document'} Page ${citation.page_number}`}
            >
              [{cid}] Page {citation.page_number}
            </button>
          );
        } else {
          tokens.push(matchStr);
        }
      }
      
      lastIndex = regex.lastIndex;
    }
    
    if (lastIndex < remaining.length) {
      tokens.push(remaining.substring(lastIndex));
    }
    
    return tokens;
  };

  // Dynamic Citation and Markdown Block Renderer
  const renderMessageContent = (msg: Message) => {
    const text = msg.content;
    const citations = msg.citations || [];
    
    const lines = text.split('\n');
    const renderedBlocks: React.ReactNode[] = [];
    let currentList: React.ReactNode[] = [];
    let currentListType: 'ol' | 'ul' | null = null;
    let blockKey = 0;
    
    const flushList = () => {
      if (currentList.length > 0) {
        if (currentListType === 'ol') {
          renderedBlocks.push(
            <ol key={`ol-${blockKey++}`} className="list-decimal pl-6 my-2.5 space-y-1 text-gray-800 text-[15px] leading-relaxed">
              {currentList}
            </ol>
          );
        } else {
          renderedBlocks.push(
            <ul key={`ul-${blockKey++}`} className="list-disc pl-6 my-2.5 space-y-1 text-gray-800 text-[15px] leading-relaxed">
              {currentList}
            </ul>
          );
        }
        currentList = [];
        currentListType = null;
      }
    };
    
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      
      if (!trimmed) {
        flushList();
        continue;
      }
      
      const ulMatch = line.match(/^(\s*)[-*]\s+(.+)$/);
      const olMatch = line.match(/^(\s*)\d+\.\s+(.+)$/);
      const headerMatch = line.match(/^(#{1,6})\s+(.+)$/);
      
      if (ulMatch) {
        if (currentListType !== 'ul') {
          flushList();
          currentListType = 'ul';
        }
        currentList.push(
          <li key={`li-${i}`} className="pl-1 text-gray-700">
            {parseInline(ulMatch[2], citations)}
          </li>
        );
      } else if (olMatch) {
        if (currentListType !== 'ol') {
          flushList();
          currentListType = 'ol';
        }
        currentList.push(
          <li key={`li-${i}`} className="pl-1 text-gray-700">
            {parseInline(olMatch[2], citations)}
          </li>
        );
      } else {
        flushList();
        
        if (headerMatch) {
          const level = headerMatch[1].length;
          const headerText = headerMatch[2];
          const headerContent = parseInline(headerText, citations);
          if (level === 1) {
            renderedBlocks.push(<h1 key={`h-${i}`} className="text-2xl font-bold text-gray-900 mt-4 mb-2">{headerContent}</h1>);
          } else if (level === 2) {
            renderedBlocks.push(<h2 key={`h-${i}`} className="text-xl font-bold text-gray-900 mt-3 mb-2">{headerContent}</h2>);
          } else {
            renderedBlocks.push(<h3 key={`h-${i}`} className="text-lg font-semibold text-gray-900 mt-3 mb-1.5">{headerContent}</h3>);
          }
        } else {
          renderedBlocks.push(
            <p key={`p-${i}`} className="my-2 text-[15px] leading-relaxed text-gray-800 whitespace-pre-wrap">
              {parseInline(line, citations)}
            </p>
          );
        }
      }
    }
    
    flushList();
    return <div className="space-y-1">{renderedBlocks}</div>;
  };

  // Open clicked citation in PDF Viewer
  const handleCitationClick = (citation: Citation) => {
    setActiveDocumentId(citation.document_id);
    setActivePage(citation.page_number);
    // Force iframe reload with new hash page fragment
    setRefreshViewerKey(prev => prev + 1);
  };

  // Document Viewer URL builder
  const getViewerUrl = () => {
    if (!activeDocumentId) return '';
    const token = localStorage.getItem('token');
    // We attach page hash parameters for browser default viewer jumping
    return `${API_URL}/api/documents/${activeDocumentId}/pdf?token=${token}#page=${activePage}`;
  };

  const filteredDocs = documents.filter(doc => {
    // 1. Search Query Filter
    const matchesSearch = doc.filename.toLowerCase().includes(searchQuery.toLowerCase());
    
    // 2. File Type Filter
    let matchesType = true;
    if (selectedFileType !== 'All') {
      matchesType = doc.file_type.toLowerCase() === selectedFileType.toLowerCase();
    }
    
    // 3. Date Range Filter
    let matchesDate = true;
    if (selectedDateRange !== 'All' && doc.created_at) {
      const docDate = new Date(doc.created_at);
      const now = new Date();
      const diffTime = now.getTime() - docDate.getTime();
      const diffDays = diffTime / (1000 * 60 * 60 * 24);
      
      if (selectedDateRange === 'Today') {
        matchesDate = docDate.toDateString() === now.toDateString();
      } else if (selectedDateRange === 'Yesterday') {
        const yesterday = new Date();
        yesterday.setDate(now.getDate() - 1);
        matchesDate = docDate.toDateString() === yesterday.toDateString();
      } else if (selectedDateRange === 'Week') {
        matchesDate = diffDays <= 7;
      } else if (selectedDateRange === 'Month') {
        matchesDate = diffDays <= 30;
      } else if (selectedDateRange === 'Year') {
        matchesDate = diffDays <= 365;
      }
    }
    
    return matchesSearch && matchesType && matchesDate;
  });

  const sortedFilteredDocs = [...filteredDocs].sort((a, b) => {
    if (sortOrder === 'newest') {
      const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return dateB - dateA;
    } else if (sortOrder === 'oldest') {
      const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return dateA - dateB;
    } else if (sortOrder === 'az') {
      return a.filename.localeCompare(b.filename);
    } else if (sortOrder === 'za') {
      return b.filename.localeCompare(a.filename);
    }
    return 0;
  });

  if (viewMode === 'start') {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-[#FBFBFB] text-gray-900 font-sans px-4">
        {/* Top Header */}
        <div className="absolute top-0 inset-x-0 px-8 py-5 flex items-center justify-between border-b border-gray-100 bg-white/80 backdrop-blur-md z-10">
          <div 
            onClick={() => setViewMode('conversations')}
            className="flex items-center space-x-2 cursor-pointer hover:opacity-80 transition"
            title="View chat history"
          >
            <span className="h-8 w-8 rounded-lg bg-gradient-to-tr from-yellow-400 to-amber-500 flex items-center justify-center text-white font-bold text-lg shadow-sm">
              <MessageSquare className="h-4.5 w-4.5 text-white" />
            </span>
            <span className="text-xl font-bold text-gray-900 tracking-tight">FileGuru</span>
          </div>
          <div className="flex items-center space-x-4">
            <span className="text-sm font-medium text-gray-500 bg-gray-100 px-3 py-1 rounded-full">{user?.full_name}</span>
            <button onClick={logout} className="text-gray-400 hover:text-red-500 transition duration-150 cursor-pointer" title="Log Out">
              <LogOut className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Center Content */}
        <div className="flex flex-col items-center max-w-2xl text-center space-y-8 mt-16">
          {/* Custom PDF logo/icon (similar to image 2 logo) */}
          <div className="relative h-20 w-20 flex items-center justify-center bg-[#1c1f24] rounded-2xl shadow-lg transform hover:scale-105 transition duration-300 border border-gray-800">
            <MessageSquare className="h-10 w-10 text-white" />
            <span className="absolute bottom-1.5 right-1.5 bg-blue-600 text-[9px] text-white font-bold px-1 py-0.5 rounded border border-[#1c1f24] leading-none">PDF</span>
          </div>

          <div className="space-y-3">
            <h1 className="text-4xl font-extrabold text-gray-900 tracking-tight">Start New Conversation</h1>
            <p className="text-base text-gray-500 max-w-lg mx-auto leading-relaxed">
              Start by uploading a new PDF, or accessing your previous uploads.
            </p>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center justify-center gap-4 pt-4">
            {/* Documents Button */}
            <button
              onClick={() => setViewMode('documents')}
              className="flex items-center space-x-2 px-6 py-3 bg-[#1e222b] hover:bg-[#2d3341] text-white rounded-xl shadow-md transition duration-200 cursor-pointer text-sm font-semibold hover:shadow-lg active:scale-95"
            >
              <Folder className="h-4 w-4" />
              <span>Documents</span>
            </button>

            {/* Upload Button */}
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="flex items-center space-x-2 px-6 py-3 bg-[#1e222b] hover:bg-[#2d3341] text-white rounded-xl shadow-md transition duration-200 cursor-pointer text-sm font-semibold hover:shadow-lg active:scale-95 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              <span>Upload</span>
            </button>
            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleUpload} 
              accept=".pdf,.docx,.pptx" 
              className="hidden" 
            />
          </div>
        </div>
      </div>
    );
  }

  if (viewMode === 'documents') {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6 font-sans w-full">
        <input 
          type="file" 
          ref={fileInputRef} 
          onChange={handleUpload} 
          accept=".pdf,.docx,.pptx" 
          className="hidden" 
        />

        <div className="w-full max-w-5xl bg-white rounded-2xl shadow-xl border border-gray-150 flex flex-col h-[85vh] overflow-hidden">
          {/* Header Row */}
          <div className="px-8 py-6 border-b border-gray-100 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <h1 className="text-2xl font-bold text-gray-800">Documents</h1>
            
            {/* Search Files Input */}
            <div className="relative w-full md:w-80">
              <Search className="absolute left-3 top-2.5 h-4.5 w-4.5 text-gray-400" />
              <input
                type="text"
                placeholder="Search for files"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition placeholder-gray-400"
              />
            </div>
          </div>

          {/* Filters Row */}
          <div className="px-8 py-4 bg-white border-b border-gray-100 flex flex-wrap gap-3">
            <button className="flex items-center space-x-2 px-3 py-1.5 border border-gray-200 rounded-xl hover:bg-gray-50 text-xs font-semibold text-gray-600 transition cursor-default">
              <span>All Folders</span>
              <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
            </button>
            
            {/* File type filter */}
            <div className="relative">
              <button 
                onClick={() => {
                  setShowTypeDropdown(prev => !prev);
                  setShowDateDropdown(false);
                }}
                className={`flex items-center space-x-2 px-3 py-1.5 border rounded-xl hover:bg-gray-50 text-xs font-semibold transition cursor-pointer ${
                  selectedFileType !== 'All' ? 'border-blue-500 bg-blue-50/20 text-blue-600 animate-fade-in' : 'border-gray-200 text-gray-600'
                }`}
              >
                <span>{selectedFileType === 'All' ? 'File type' : `File type: ${selectedFileType.toUpperCase()}`}</span>
                <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
              </button>
              
              {showTypeDropdown && (
                <>
                  <div className="fixed inset-0 z-20" onClick={() => setShowTypeDropdown(false)} />
                  <div className="absolute left-0 mt-1 w-48 rounded-xl bg-white border border-gray-200 shadow-xl py-1.5 z-30">
                    {['All', 'pdf', 'docx', 'pptx'].map(type => (
                      <button
                        key={type}
                        onClick={() => {
                          setSelectedFileType(type);
                          setShowTypeDropdown(false);
                        }}
                        className="w-full text-left px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 flex items-center justify-between transition cursor-pointer"
                      >
                        <span className="uppercase">{type === 'All' ? 'All file types' : type}</span>
                        {selectedFileType === type && <Check className="h-3.5 w-3.5 text-blue-600" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Date range filter */}
            <div className="relative">
              <button 
                onClick={() => {
                  setShowDateDropdown(prev => !prev);
                  setShowTypeDropdown(false);
                }}
                className={`flex items-center space-x-2 px-3 py-1.5 border rounded-xl hover:bg-gray-50 text-xs font-semibold transition cursor-pointer ${
                  selectedDateRange !== 'All' ? 'border-blue-500 bg-blue-50/20 text-blue-600 animate-fade-in' : 'border-gray-200 text-gray-600'
                }`}
              >
                <Calendar className="h-3.5 w-3.5 text-gray-400" />
                <span>
                  {selectedDateRange === 'All' 
                    ? 'Date range' 
                    : `Date range: ${
                        selectedDateRange === 'Week' ? 'Last week' :
                        selectedDateRange === 'Month' ? 'Last month' :
                        selectedDateRange === 'Year' ? 'Last year' : selectedDateRange
                      }`
                  }
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
              </button>
              
              {showDateDropdown && (
                <>
                  <div className="fixed inset-0 z-20" onClick={() => setShowDateDropdown(false)} />
                  <div className="absolute left-0 mt-1 w-48 rounded-xl bg-white border border-gray-200 shadow-xl py-1.5 z-30">
                    {[
                      { key: 'All', label: 'All time' },
                      { key: 'Today', label: 'Today' },
                      { key: 'Yesterday', label: 'Yesterday' },
                      { key: 'Week', label: 'Last week' },
                      { key: 'Month', label: 'Last month' },
                      { key: 'Year', label: 'Last year' }
                    ].map(item => (
                      <button
                        key={item.key}
                        onClick={() => {
                          setSelectedDateRange(item.key);
                          setShowDateDropdown(false);
                        }}
                        className="w-full text-left px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 flex items-center justify-between transition cursor-pointer"
                      >
                        <span>{item.label}</span>
                        {selectedDateRange === item.key && <Check className="h-3.5 w-3.5 text-blue-600" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Files Grid Area */}
          <div className="flex-1 overflow-y-auto p-8 bg-white">
            {uploading && (
              <div className="mb-6 p-4 bg-blue-50/50 border border-blue-100 rounded-xl flex items-center space-x-3 animate-pulse">
                <div className="animate-spin rounded-full h-4 w-4 border-2 border-blue-600 border-t-transparent" />
                <span className="text-sm font-semibold text-blue-700">Ingesting and parsing document...</span>
              </div>
            )}

            {errorMsg && (
              <div className="mb-6 p-4 bg-red-50 border border-red-150 rounded-xl text-sm text-red-600">
                {errorMsg}
              </div>
            )}

            {sortedFilteredDocs.length === 0 && !uploading ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-400 space-y-4">
                <Folder className="h-16 w-16 text-gray-200" />
                <div className="text-center">
                  <p className="text-base font-semibold text-gray-600">No documents found</p>
                  <p className="text-xs max-w-xs mt-1">
                    Upload documents from the start page to view them here.
                  </p>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {sortedFilteredDocs.map((doc) => {
                  const isSelected = selectedDocIds.includes(doc.id);
                  const dateStr = formatFullUploadDate(doc.created_at);
                  const timeStr = formatTimeLabel(doc.created_at);

                  return (
                    <div
                      key={doc.id}
                      onClick={() => handleToggleDocSelect(doc.id)}
                      className={`group relative p-5 border rounded-2xl flex items-start space-x-4 transition cursor-pointer hover:shadow-md ${
                        isSelected
                          ? 'border-blue-500 bg-blue-50/10 shadow-sm'
                          : 'border-gray-200 hover:border-gray-300 bg-white'
                      }`}
                    >
                      {/* PDF Graphic Icon Box */}
                      <div className="h-14 w-14 shrink-0 rounded-xl bg-gray-50 flex items-center justify-center border border-gray-100 relative">
                        <FileText className={`h-7 w-7 ${doc.status === 'processing' ? 'text-orange-400 animate-pulse' : 'text-gray-500'}`} />
                        <span className="absolute bottom-1 bg-gray-200 text-[8px] text-gray-600 font-bold px-1 rounded-sm border border-white uppercase">{doc.file_type}</span>
                      </div>

                      {/* File Details */}
                      <div className="overflow-hidden space-y-1">
                        <p className="text-sm font-bold text-gray-800 truncate pr-4" title={doc.filename}>
                          {doc.filename}
                        </p>
                        <div className="flex flex-col text-[10px] text-gray-400 font-semibold">
                          <span>{dateStr}</span>
                          <span>{timeStr}</span>
                        </div>
                        {doc.status === 'processing' && (
                          <span className="inline-block px-1.5 py-0.5 bg-orange-50 text-orange-600 text-[9px] font-bold rounded">Processing</span>
                        )}
                      </div>

                      {/* Selection Badge Indicator */}
                      {isSelected && (
                        <div className="absolute top-3 right-3 h-5 w-5 bg-blue-600 rounded-full flex items-center justify-center shadow-sm">
                          <Check className="h-3 w-3 text-white stroke-[3px]" />
                        </div>
                      )}

                      {/* Delete Button */}
                      <button
                        onClick={(e) => handleDeleteDoc(doc.id, e)}
                        className="absolute bottom-3 right-3 text-gray-300 hover:text-red-500 opacity-0 group-hover:opacity-100 transition duration-150 p-1 rounded hover:bg-red-50 cursor-pointer"
                        title="Delete Document"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Footer Controls */}
          <div className="px-8 py-5 bg-gray-50 border-t border-gray-100 flex items-center justify-end space-x-3">
            <button
              onClick={() => {
                setSelectedDocIds([]);
                setViewMode('start');
              }}
              className="px-5 py-2.5 bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 rounded-xl text-sm font-semibold transition cursor-pointer active:scale-95 shadow-sm"
            >
              Cancel
            </button>
            <button
              onClick={handleStartConversationFromDocs}
              disabled={selectedDocIds.length === 0}
              className="px-6 py-2.5 bg-[#1e222b] hover:bg-[#2d3341] text-white disabled:opacity-40 disabled:pointer-events-none rounded-xl text-sm font-semibold transition cursor-pointer active:scale-95 shadow-md hover:shadow-lg"
            >
              Start Conversation
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (viewMode === 'conversations') {
    interface GroupedSessions {
      [category: string]: ChatSession[];
    }

    const groupSessionsByDate = (sessionsList: ChatSession[]): GroupedSessions => {
      const groups: GroupedSessions = {
        'Today': [],
        'Yesterday': [],
        'This Week': [],
        'This Month': [],
        'Older': []
      };

      const now = new Date();
      const todayStr = now.toDateString();
      
      const yesterday = new Date();
      yesterday.setDate(now.getDate() - 1);
      const yesterdayStr = yesterday.toDateString();

      const startOfWeek = new Date();
      startOfWeek.setDate(now.getDate() - now.getDay()); // Sunday of this week
      startOfWeek.setHours(0,0,0,0);

      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

      sessionsList.forEach(session => {
        const sessionDate = parseDate(session.updated_at || session.created_at);
        const sessionDateStr = sessionDate.toDateString();

        if (sessionDateStr === todayStr) {
          groups['Today'].push(session);
        } else if (sessionDateStr === yesterdayStr) {
          groups['Yesterday'].push(session);
        } else if (sessionDate.getTime() >= startOfWeek.getTime()) {
          groups['This Week'].push(session);
        } else if (sessionDate.getTime() >= startOfMonth.getTime()) {
          groups['This Month'].push(session);
        } else {
          groups['Older'].push(session);
        }
      });

      return Object.keys(groups).reduce((acc: GroupedSessions, key) => {
        if (groups[key].length > 0) {
          acc[key] = groups[key];
        }
        return acc;
      }, {});
    };

    const getSessionDocumentNames = (sessionDocIds: string[]) => {
      if (!sessionDocIds || sessionDocIds.length === 0) return 'No documents';
      const names = sessionDocIds
        .map(docId => documents.find(d => d.id === docId)?.filename)
        .filter(Boolean);
      if (names.length === 0) return 'Unknown document';
      return names.join(', ');
    };

    const filteredSessions = sessions.filter(session => {
      const matchesTitle = session.title.toLowerCase().includes(sessionSearchQuery.toLowerCase());
      const matchesDocs = session.document_ids.some(docId => {
        const docName = documents.find(d => d.id === docId)?.filename || '';
        return docName.toLowerCase().includes(sessionSearchQuery.toLowerCase());
      });
      return matchesTitle || matchesDocs;
    });

    const grouped = groupSessionsByDate(filteredSessions);
    
    return (
      <div className="flex h-screen bg-[#FBFBFB] overflow-hidden font-sans">
        {/* Left Sidebar */}
        <div className="w-64 bg-white border-r border-gray-150 flex flex-col justify-between shrink-0">
          <div className="flex flex-col py-6 px-4 space-y-7">
            {/* Brand Logo & Name */}
            <div className="flex items-center space-x-2 px-2 cursor-pointer" onClick={() => setViewMode('start')}>
              <span className="h-8 w-8 rounded-lg bg-gradient-to-tr from-yellow-400 to-amber-500 flex items-center justify-center text-white font-bold text-lg shadow-sm">
                <MessageSquare className="h-4.5 w-4.5 text-white" />
              </span>
              <span className="text-xl font-bold text-gray-900 tracking-tight">FileGuru</span>
              <span className="text-[10px] bg-blue-50 text-blue-600 font-bold px-1.5 py-0.5 rounded-full border border-blue-100">Free</span>
            </div>

            {/* Navigation links */}
            <div className="space-y-1">
              <button 
                onClick={() => setViewMode('conversations')}
                className="w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl bg-gray-100 text-blue-600 text-sm font-semibold transition"
              >
                <MessageSquare className="h-4.5 w-4.5" />
                <span>Conversation</span>
              </button>
              
              <button 
                onClick={() => setViewMode('documents_manager')}
                className="w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl hover:bg-gray-50 text-gray-600 hover:text-gray-900 text-sm font-semibold transition cursor-pointer"
              >
                <Folder className="h-4.5 w-4.5" />
                <span>Documents</span>
              </button>
            </div>
          </div>
          
          {/* User profile bottom */}
          <div className="p-4 border-t border-gray-100 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="h-8 w-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 font-bold text-xs">
                {user?.full_name?.charAt(0).toUpperCase()}
              </div>
              <span className="text-xs font-bold text-gray-700 truncate max-w-[120px]">{user?.full_name}</span>
            </div>
            <button onClick={logout} className="text-gray-400 hover:text-red-500 p-1.5 rounded-lg hover:bg-gray-50 transition cursor-pointer">
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col h-full overflow-hidden">
          {/* Top Navbar */}
          <div className="h-16 px-8 border-b border-gray-100 bg-white flex items-center justify-between shrink-0">
            <div className="flex flex-col">
              <h1 className="text-xl font-extrabold text-gray-900 leading-tight">Conversations</h1>
              <p className="text-[11px] text-gray-400 font-medium">Chat with documents like pdf, docx, and docs</p>
            </div>
            
            <div className="flex items-center space-x-4">
              {/* Search input */}
              <div className="relative w-64">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
                <input
                  type="text"
                  placeholder="Search..."
                  value={sessionSearchQuery}
                  onChange={(e) => setSessionSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-4 py-1.5 border border-gray-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition placeholder-gray-400"
                />
              </div>

              {/* New Chat Button */}
              <button
                onClick={() => setViewMode('start')}
                className="flex items-center space-x-1.5 px-4 py-2 bg-[#1e222b] hover:bg-[#2d3341] text-white rounded-xl text-xs font-bold transition shadow-sm hover:shadow active:scale-95 cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>New Chat</span>
              </button>
            </div>
          </div>

          {/* Conversations List Scroll Container */}
          <div className="flex-1 overflow-y-auto px-8 py-6 bg-white">
            {filteredSessions.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-400 space-y-4">
                <MessageSquare className="h-16 w-16 text-gray-200" />
                <div className="text-center">
                  <p className="text-base font-semibold text-gray-600">No conversations found</p>
                  <p className="text-xs max-w-xs mt-1">Start a new conversation with a document to view history here.</p>
                </div>
              </div>
            ) : (
              <div className="space-y-8 max-w-4xl">
                {Object.keys(grouped).map(groupName => (
                  <div key={groupName} className="space-y-3">
                    {/* Date Heading */}
                    <h2 className="text-xs font-bold text-gray-400 tracking-wider uppercase">{groupName}</h2>
                    
                    {/* Session Cards List */}
                    <div className="space-y-3">
                      {grouped[groupName].map(session => {
                        const dateLabel = parseDate(session.updated_at || session.created_at).toLocaleString('en-US', {
                          weekday: 'long',
                          month: 'long',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                          hour12: true
                        });
                        const docNames = getSessionDocumentNames(session.document_ids);

                        return (
                          <div
                            key={session.id}
                            onClick={() => {
                              setActiveSessionId(session.id);
                              if (session.document_ids && session.document_ids.length > 0) {
                                setActiveDocumentId(session.document_ids[0]);
                                setActivePage(1);
                              }
                              setViewMode('workspace');
                            }}
                            className="group flex items-center justify-between p-4 border border-gray-100 hover:border-gray-250 bg-[#FCFCFD] hover:bg-white rounded-2xl cursor-pointer hover:shadow-sm transition duration-200"
                          >
                            <div className="flex items-start space-x-4 min-w-0 flex-1">
                              {/* Message bubble icon container */}
                              <div className="h-10 w-10 shrink-0 bg-gray-50 border border-gray-100 rounded-xl flex items-center justify-center text-gray-400 group-hover:bg-blue-50 group-hover:text-blue-500 transition duration-200">
                                <MessageSquare className="h-5 w-5" />
                              </div>
                              
                              <div className="space-y-1 min-w-0 flex-1">
                                <h3 className="text-sm font-bold text-gray-800 truncate pr-4 group-hover:text-blue-600 transition">
                                  {session.title}
                                </h3>
                                <p className="text-[11px] text-gray-400 font-semibold flex flex-wrap items-center gap-1.5">
                                  <span>{dateLabel}</span>
                                  <span className="text-gray-200">•</span>
                                  <span className="text-gray-500 italic truncate max-w-sm">
                                    Document(s): {docNames}
                                  </span>
                                </p>
                              </div>
                            </div>

                            {/* Actions / Delete */}
                            <button
                              onClick={(e) => handleDeleteSession(session.id, e)}
                              className="text-gray-300 hover:text-red-500 p-2 rounded-lg hover:bg-red-50 transition shrink-0 opacity-0 group-hover:opacity-100 cursor-pointer"
                              title="Delete Conversation"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (viewMode === 'documents_manager') {
    return (
      <div className="flex h-screen bg-[#FBFBFB] overflow-hidden font-sans">
        {/* Left Sidebar */}
        <div className="w-64 bg-white border-r border-gray-150 flex flex-col justify-between shrink-0">
          <div className="flex flex-col py-6 px-4 space-y-7">
            {/* Brand Logo & Name */}
            <div className="flex items-center space-x-2 px-2 cursor-pointer" onClick={() => setViewMode('start')}>
              <span className="h-8 w-8 rounded-lg bg-gradient-to-tr from-yellow-400 to-amber-500 flex items-center justify-center text-white font-bold text-lg shadow-sm">
                <MessageSquare className="h-4.5 w-4.5 text-white" />
              </span>
              <span className="text-xl font-bold text-gray-900 tracking-tight">FileGuru</span>
              <span className="text-[10px] bg-blue-50 text-blue-600 font-bold px-1.5 py-0.5 rounded-full border border-blue-100">Free</span>
            </div>

            {/* Navigation links */}
            <div className="space-y-1">
              <button 
                onClick={() => setViewMode('conversations')}
                className="w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl hover:bg-gray-50 text-gray-600 hover:text-gray-900 text-sm font-semibold transition cursor-pointer"
              >
                <MessageSquare className="h-4.5 w-4.5" />
                <span>Conversation</span>
              </button>
              
              <button 
                onClick={() => setViewMode('documents_manager')}
                className="w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl bg-gray-100 text-blue-600 text-sm font-semibold transition"
              >
                <Folder className="h-4.5 w-4.5" />
                <span>Documents</span>
              </button>
            </div>
          </div>
          
          {/* User profile bottom */}
          <div className="p-4 border-t border-gray-100 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="h-8 w-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 font-bold text-xs">
                {user?.full_name?.charAt(0).toUpperCase()}
              </div>
              <span className="text-xs font-bold text-gray-700 truncate max-w-[120px]">{user?.full_name}</span>
            </div>
            <button onClick={logout} className="text-gray-400 hover:text-red-500 p-1.5 rounded-lg hover:bg-gray-50 transition cursor-pointer">
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col h-full overflow-hidden">
          {/* Top Navbar */}
          <div className="h-16 px-8 border-b border-gray-100 bg-white flex items-center justify-between shrink-0">
            <div className="flex flex-col">
              <h1 className="text-xl font-extrabold text-gray-900 leading-tight">Documents</h1>
              <p className="text-[11px] text-gray-400 font-medium">View all your uploaded documents here</p>
            </div>
            
            <div className="flex items-center space-x-4">
              <button 
                className="flex items-center space-x-1.5 px-4 py-2 border border-gray-250 hover:bg-gray-50 rounded-xl text-xs font-bold text-gray-700 transition active:scale-95 cursor-pointer"
              >
                <span>+ Create folder</span>
              </button>

              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="flex items-center space-x-1.5 px-4 py-2 bg-gray-900 hover:bg-gray-800 text-white rounded-xl text-xs font-bold transition shadow-sm hover:shadow active:scale-95 cursor-pointer disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Upload</span>
              </button>
              <input 
                type="file" 
                ref={fileInputRef} 
                onChange={handleUpload} 
                accept=".pdf,.docx,.pptx" 
                className="hidden" 
              />
            </div>
          </div>

          {/* Filtering and Search Row */}
          <div className="px-8 py-4 bg-white border-b border-gray-100 flex flex-wrap items-center justify-between gap-4 shrink-0">
            <div className="flex flex-wrap items-center gap-3">
              {/* Search input */}
              <div className="relative w-64">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
                <input
                  type="text"
                  placeholder="Search..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-4 py-1.5 border border-gray-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition placeholder-gray-400"
                />
              </div>

              {/* All Folders dropdown */}
              <button className="flex items-center space-x-2 px-3 py-1.5 border border-gray-200 rounded-xl hover:bg-gray-50 text-xs font-semibold text-gray-600 transition cursor-default">
                <span>All Folders</span>
                <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
              </button>

              {/* File type filter */}
              <div className="relative">
                <button 
                  onClick={() => {
                    setShowTypeDropdown(prev => !prev);
                    setShowDateDropdown(false);
                  }}
                  className={`flex items-center space-x-2 px-3 py-1.5 border rounded-xl hover:bg-gray-50 text-xs font-semibold transition cursor-pointer ${
                    selectedFileType !== 'All' ? 'border-blue-500 bg-blue-50/20 text-blue-600' : 'border-gray-200 text-gray-600'
                  }`}
                >
                  <span>{selectedFileType === 'All' ? 'File type' : `File type: ${selectedFileType.toUpperCase()}`}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
                </button>
                
                {showTypeDropdown && (
                  <>
                    <div className="fixed inset-0 z-20" onClick={() => setShowTypeDropdown(false)} />
                    <div className="absolute left-0 mt-1 w-48 rounded-xl bg-white border border-gray-200 shadow-xl py-1.5 z-30">
                      {['All', 'pdf', 'docx', 'pptx'].map(type => (
                        <button
                          key={type}
                          onClick={() => {
                            setSelectedFileType(type);
                            setShowTypeDropdown(false);
                          }}
                          className="w-full text-left px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 flex items-center justify-between transition cursor-pointer"
                        >
                          <span className="uppercase">{type === 'All' ? 'All file types' : type}</span>
                          {selectedFileType === type && <Check className="h-3.5 w-3.5 text-blue-600" />}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>

              {/* Date range filter */}
              <div className="relative">
                <button 
                  onClick={() => {
                    setShowDateDropdown(prev => !prev);
                    setShowTypeDropdown(false);
                  }}
                  className={`flex items-center space-x-2 px-3 py-1.5 border rounded-xl hover:bg-gray-50 text-xs font-semibold transition cursor-pointer ${
                    selectedDateRange !== 'All' ? 'border-blue-500 bg-blue-50/20 text-blue-600' : 'border-gray-200 text-gray-600'
                  }`}
                >
                  <Calendar className="h-3.5 w-3.5 text-gray-400" />
                  <span>
                    {selectedDateRange === 'All' 
                      ? 'Date range' 
                      : `Date range: ${
                          selectedDateRange === 'Week' ? 'Last week' :
                          selectedDateRange === 'Month' ? 'Last month' :
                          selectedDateRange === 'Year' ? 'Last year' : selectedDateRange
                        }`
                    }
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
                </button>
                
                {showDateDropdown && (
                  <>
                    <div className="fixed inset-0 z-20" onClick={() => setShowDateDropdown(false)} />
                    <div className="absolute left-0 mt-1 w-48 rounded-xl bg-white border border-gray-200 shadow-xl py-1.5 z-30">
                      {[
                        { key: 'All', label: 'All time' },
                        { key: 'Today', label: 'Today' },
                        { key: 'Yesterday', label: 'Yesterday' },
                        { key: 'Week', label: 'Last week' },
                        { key: 'Month', label: 'Last month' },
                        { key: 'Year', label: 'Last year' }
                      ].map(item => (
                        <button
                          key={item.key}
                          onClick={() => {
                            setSelectedDateRange(item.key);
                            setShowDateDropdown(false);
                          }}
                          className="w-full text-left px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 flex items-center justify-between transition cursor-pointer"
                        >
                          <span>{item.label}</span>
                          {selectedDateRange === item.key && <Check className="h-3.5 w-3.5 text-blue-600" />}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center space-x-3 text-xs font-semibold text-gray-500">
              {/* Sort Order Dropdown */}
              <div className="relative">
                <button 
                  onClick={() => setShowSortDropdown(prev => !prev)}
                  className="flex items-center space-x-1.5 px-3 py-1.5 border border-gray-250 rounded-xl hover:bg-gray-50 transition cursor-pointer text-gray-600"
                >
                  <span>Sort order: {
                    sortOrder === 'newest' ? 'Newest first' :
                    sortOrder === 'oldest' ? 'Oldest first' :
                    sortOrder === 'az' ? 'Name A-Z' : 'Name Z-A'
                  }</span>
                  <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
                </button>
                {showSortDropdown && (
                  <>
                    <div className="fixed inset-0 z-20" onClick={() => setShowSortDropdown(false)} />
                    <div className="absolute right-0 mt-1 w-44 rounded-xl bg-white border border-gray-200 shadow-xl py-1.5 z-30">
                      {[
                        { key: 'newest', label: 'Newest first' },
                        { key: 'oldest', label: 'Oldest first' },
                        { key: 'az', label: 'Name A-Z' },
                        { key: 'za', label: 'Name Z-A' }
                      ].map(item => (
                        <button
                          key={item.key}
                          onClick={() => {
                            setSortOrder(item.key as any);
                            setShowSortDropdown(false);
                          }}
                          className="w-full text-left px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 flex items-center justify-between transition cursor-pointer"
                        >
                          <span>{item.label}</span>
                          {sortOrder === item.key && <Check className="h-3.5 w-3.5 text-blue-600" />}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>

              {/* Grid/List View Toggle */}
              <button 
                onClick={() => setIsGridView(prev => !prev)}
                className="flex items-center space-x-1.5 px-3 py-1.5 border border-gray-250 rounded-xl hover:bg-gray-50 transition cursor-pointer text-gray-600"
              >
                <span>{isGridView ? 'List view' : 'Grid view'}</span>
              </button>
            </div>
          </div>

          {/* Documents Table Scroll Container */}
          <div className="flex-1 overflow-y-auto px-8 py-6 bg-white">
            {uploading && (
              <div className="mb-6 p-4 bg-blue-50/50 border border-blue-100 rounded-xl flex items-center space-x-3 animate-pulse">
                <div className="animate-spin rounded-full h-4 w-4 border-2 border-blue-600 border-t-transparent" />
                <span className="text-sm font-semibold text-blue-700">Ingesting and parsing document...</span>
              </div>
            )}

            {sortedFilteredDocs.length === 0 && !uploading ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-400 space-y-4">
                <Folder className="h-16 w-16 text-gray-200" />
                <div className="text-center">
                  <p className="text-base font-semibold text-gray-600">No documents found</p>
                  <p className="text-xs max-w-xs mt-1">Upload documents to view them here.</p>
                </div>
              </div>
            ) : isGridView ? (
              /* Grid Layout */
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6 animate-fade-in">
                {sortedFilteredDocs.map(doc => {
                  const dateStr = formatFullUploadDate(doc.created_at);
                  const timeStr = formatTimeLabel(doc.created_at);
                  
                  // File icon color/type
                  let iconColor = 'text-gray-500 bg-gray-50 border-gray-100';
                  if (doc.file_type.toLowerCase() === 'pdf') {
                    iconColor = 'text-red-500 bg-red-50/50 border-red-100';
                  } else if (doc.file_type.toLowerCase() === 'txt') {
                    iconColor = 'text-blue-500 bg-blue-50/50 border-blue-100';
                  } else if (['doc', 'docx'].includes(doc.file_type.toLowerCase())) {
                    iconColor = 'text-indigo-500 bg-indigo-50/50 border-indigo-100';
                  }

                  return (
                    <div 
                      key={doc.id}
                      className="group border border-gray-150 hover:border-gray-250 hover:shadow-md bg-[#FCFCFD] hover:bg-white rounded-2xl p-5 flex flex-col items-center justify-between transition duration-200 relative h-64 shadow-sm"
                    >
                      {/* Big File Icon */}
                      <div className={`h-20 w-20 rounded-2xl flex items-center justify-center border relative mt-2 shrink-0 ${iconColor}`}>
                        <FileText className="h-10 w-10" />
                        <span className="absolute bottom-1.5 bg-white text-[7.5px] font-extrabold px-1.5 py-0.5 rounded border uppercase tracking-wider leading-none shadow-sm">{doc.file_type}</span>
                      </div>

                      {/* File Info */}
                      <div className="text-center w-full mt-4 space-y-1 px-1">
                        <p className="text-sm font-bold text-gray-800 truncate" title={doc.filename}>
                          {doc.filename}
                        </p>
                        <div className="flex flex-col items-center text-[10px] text-gray-400 font-semibold">
                          <span>{formatFileSize(doc.file_size)}</span>
                          <span className="mt-0.5 text-gray-400">{dateStr} • {timeStr}</span>
                        </div>
                        {doc.status === 'processing' && (
                          <span className="inline-block px-1.5 py-0.5 bg-orange-50 text-orange-600 text-[9px] font-bold rounded animate-pulse">Processing</span>
                        )}
                      </div>

                      {/* Footer Actions */}
                      <div className="flex items-center justify-between border-t border-gray-100 pt-3 mt-4 w-full">
                        {/* Start Chat bubble icon */}
                        <button
                          onClick={async () => {
                            try {
                              const res = await axios.post(`${API_URL}/api/chats/`, { document_ids: [doc.id] });
                              setSessions(prev => {
                                if (prev.some(s => s.id === res.data.id)) return prev;
                                return [res.data, ...prev];
                              });
                              setActiveSessionId(res.data.id);
                              setActiveDocumentId(doc.id);
                              setActivePage(1);
                              setViewMode('workspace');
                            } catch (err) {
                              console.error('Failed to start conversation from documents manager:', err);
                            }
                          }}
                          className="p-1.5 text-gray-400 hover:text-blue-500 hover:bg-blue-50 rounded-lg transition cursor-pointer"
                          title="Start Chat"
                        >
                          <MessageSquare className="h-4.5 w-4.5" />
                        </button>

                        {/* Delete Document Action */}
                        <button
                          onClick={(e) => handleDeleteDoc(doc.id, e)}
                          className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition cursor-pointer"
                          title="Delete Document"
                        >
                          <Trash2 className="h-4.5 w-4.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Table Layout */
              <div className="w-full border border-gray-150 rounded-2xl overflow-hidden bg-white shadow-sm animate-fade-in">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#FCFCFD] border-b border-gray-150 text-[11px] font-bold text-gray-500 uppercase tracking-wider">
                      <th className="py-3 px-4 w-10">
                        <input type="checkbox" className="rounded text-blue-600 cursor-default" readOnly />
                      </th>
                      <th className="py-3 px-4">File Name</th>
                      <th className="py-3 px-4 w-28">Size</th>
                      <th className="py-3 px-4 w-48">Date created</th>
                      <th className="py-3 px-4 w-24 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {sortedFilteredDocs.map(doc => {
                      const dateStr = formatFullUploadDate(doc.created_at);
                      const timeStr = formatTimeLabel(doc.created_at);
                      
                      return (
                        <tr key={doc.id} className="hover:bg-[#FCFCFD] transition duration-150 text-sm text-gray-700">
                          <td className="py-4 px-4">
                            <input type="checkbox" className="rounded text-blue-600 cursor-default" readOnly />
                          </td>
                          <td className="py-4 px-4 font-bold flex items-center space-x-3 min-w-0">
                            <div className="h-9 w-9 rounded-lg bg-gray-50 flex items-center justify-center border border-gray-100 relative shrink-0">
                              <FileText className="h-5 w-5 text-gray-500" />
                              <span className="absolute bottom-0.5 bg-gray-200 text-[6.5px] text-gray-600 font-extrabold px-0.8 py-0.1 rounded-sm uppercase tracking-wide border border-white leading-none scale-90">{doc.file_type}</span>
                            </div>
                            <span className="truncate max-w-sm" title={doc.filename}>{doc.filename}</span>
                          </td>
                          <td className="py-4 px-4 text-xs font-semibold text-gray-500">
                            {formatFileSize(doc.file_size)}
                          </td>
                          <td className="py-4 px-4">
                            <div className="flex flex-col">
                              <span className="text-xs font-bold text-gray-800">{dateStr}</span>
                              <span className="text-[10px] text-gray-400 font-semibold">{timeStr}</span>
                            </div>
                          </td>
                          <td className="py-4 px-4 text-center">
                            <div className="flex items-center justify-center space-x-2">
                              {/* Chat Action icon */}
                              <button
                                onClick={async () => {
                                  try {
                                    const res = await axios.post(`${API_URL}/api/chats/`, { document_ids: [doc.id] });
                                    setSessions(prev => {
                                      if (prev.some(s => s.id === res.data.id)) return prev;
                                      return [res.data, ...prev];
                                    });
                                    setActiveSessionId(res.data.id);
                                    setActiveDocumentId(doc.id);
                                    setActivePage(1);
                                    setViewMode('workspace');
                                  } catch (err) {
                                    console.error('Failed to start conversation from documents manager:', err);
                                  }
                                }}
                                className="p-1.5 text-gray-400 hover:text-blue-500 rounded-lg hover:bg-blue-50 transition cursor-pointer"
                                title="Start Chat"
                              >
                                <MessageSquare className="h-4.5 w-4.5" />
                              </button>
                              
                              {/* Delete Document Action */}
                              <button
                                onClick={(e) => handleDeleteDoc(doc.id, e)}
                                className="p-1.5 text-gray-400 hover:text-red-500 rounded-lg hover:bg-red-50 transition cursor-pointer"
                                title="Delete Document"
                              >
                                <Trash2 className="h-4.5 w-4.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="py-4 text-center border-t border-gray-100 bg-[#FCFCFD]">
                  <span className="text-xs font-semibold text-gray-400">Nothing more to show...</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // viewMode === 'workspace' (Split Screen chatbot + PDF viewer)
  return (
    <div className="flex flex-col h-screen bg-gray-50 text-gray-900 overflow-hidden font-sans w-full">
      {/* 1. Full-width Workspace Top Header */}
      <div className="h-14 px-6 border-b border-gray-150 flex items-center justify-between bg-white shrink-0 z-20 shadow-sm">
        {/* Left Side: Back Arrow, Brand, and Document Dropdown */}
        <div className="flex items-center space-x-4">
          <button 
            onClick={() => setViewMode('documents_manager')}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 transition cursor-pointer"
            title="Back to documents manager"
          >
            <ArrowLeft className="h-4.5 w-4.5" />
          </button>
          
          <div 
            onClick={() => setViewMode('conversations')}
            className="flex items-center space-x-2 cursor-pointer hover:opacity-80 transition"
            title="View chat history"
          >
            <span className="h-8 w-8 rounded-lg bg-gradient-to-tr from-yellow-400 to-amber-500 flex items-center justify-center text-white font-bold text-lg shadow-sm">
              <MessageSquare className="h-4.5 w-4.5 text-white" />
            </span>
            <span className="text-base font-extrabold text-gray-900 tracking-tight">FileGuru</span>
          </div>

          <div className="h-4 w-[1px] bg-gray-200" />

          {/* Active Document Selector Dropdown */}
          <div className="relative">
            <button 
              onClick={() => setShowDocDropdown(prev => !prev)}
              className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg hover:bg-gray-100 text-sm font-semibold text-gray-700 transition cursor-pointer"
            >
              <span className="truncate max-w-[180px]">
                {documents.find(d => d.id === activeDocumentId)?.filename || "Select Document"}
              </span>
              <ChevronDown className="h-4 w-4 text-gray-400" />
            </button>
            
            {showDocDropdown && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setShowDocDropdown(false)} />
                <div className="absolute left-0 mt-1 w-64 rounded-xl bg-white border border-gray-200 shadow-xl py-1.5 z-30">
                  {selectedDocIds.map(docId => {
                    const doc = documents.find(d => d.id === docId);
                    if (!doc) return null;
                    return (
                      <button
                        key={docId}
                        onClick={() => {
                          setActiveDocumentId(docId);
                          setActivePage(1);
                          setShowDocDropdown(false);
                        }}
                        className="w-full text-left px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 flex items-center space-x-2 transition cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5 text-blue-500" />
                        <span className="truncate flex-1 text-left">{doc.filename}</span>
                        {activeDocumentId === docId && <Check className="h-3 w-3 text-blue-600 stroke-[3px]" />}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Right Side: User Profile */}
        <div className="flex items-center space-x-2">
          <span className="text-xs font-bold text-gray-700 bg-gray-100 px-3 py-1.5 rounded-full">{user?.full_name}</span>
          <button onClick={logout} className="text-gray-400 hover:text-red-500 p-1.5 rounded-lg hover:bg-gray-100 transition cursor-pointer" title="Log Out">
            <LogOut className="h-4.5 w-4.5" />
          </button>
        </div>
      </div>

      {/* 2. Main Split Content Area */}
      <div ref={containerRef} className="flex-1 flex flex-row overflow-hidden w-full relative">
        {/* Transparent overlay to prevent iframe from stealing mouse events during drag */}
        {isDragging && (
          <div className="absolute inset-0 z-50 cursor-col-resize" style={{ background: 'transparent' }} />
        )}
        
        {/* LEFT PANEL: Clean full-height chatbot conversation */}
        <div style={{ width: `${splitRatio}%` }} className="flex flex-col bg-white h-full border-r border-gray-200 shrink-0">
          {/* Full-Height Chat Messages stream */}
          <div className="flex-1 overflow-y-auto px-8 py-6 space-y-6">
            {loadingHistory ? (
              <div className="flex flex-col items-center justify-center h-full space-y-3">
                <div className="animate-spin rounded-full h-7 w-7 border-3 border-blue-600 border-t-transparent" />
                <span className="text-sm text-gray-500 font-semibold">Loading chat history...</span>
              </div>
            ) : messages.length === 0 ? (
              loadingGreeting ? (
                <div className="flex flex-col items-center justify-center h-full space-y-3 py-10">
                  <div className="animate-spin rounded-full h-8 w-8 border-4 border-blue-600 border-t-transparent" />
                  <span className="text-sm text-gray-500 font-semibold">Analyzing document structure & contents...</span>
                </div>
              ) : (
                <div className="space-y-6 text-gray-800 text-[15px] leading-relaxed max-w-2xl mx-auto py-4">
                  {/* Multilingual Intro Greeting */}
                  <p className="text-gray-800 font-medium">
                    I’m a multilingual document assistant that can help you understand, summarize, and answer questions about the uploaded documents (and I can do so in multiple languages if needed).
                  </p>                  {/* Context Summary Heading */}
                  <div className="space-y-2">
                    <p className="font-extrabold text-gray-900 text-base">
                      Context summary (from {selectedDocIds.length > 1 ? 'your documents' : 'the document'})
                    </p>
                    <div className="text-gray-700 leading-relaxed pl-1">
                      {renderMessageContent({
                        id: 'summary-message',
                        session_id: '',
                        role: 'assistant',
                        content: initialSummary || "Analyzing document structure and preparing detailed overview...",
                        created_at: ''
                      })}
                    </div>
                  </div>

                  {/* 5 Questions Heading and List */}
                  <div className="space-y-3 pt-2">
                    <p className="font-extrabold text-gray-900 text-base">
                      5 questions you could ask based on {selectedDocIds.length > 1 ? 'these documents' : 'this document'}
                    </p>
                    <ol className="list-decimal pl-5 space-y-2.5">
                      {initialQuestions.map((q, i) => (
                        <li key={i}>
                          <button
                            type="button"
                            onClick={() => handleSendPromptDirect(q)}
                            className="text-left text-blue-600 hover:text-blue-800 hover:underline transition font-semibold cursor-pointer py-0.5 inline-block text-[15px] leading-normal"
                          >
                            {q}
                          </button>
                        </li>
                      ))}
                    </ol>
                  </div>

                  {/* Help note */}
                  <p className="text-gray-500 font-semibold pt-1">
                    Please go ahead and ask me any question about the {selectedDocIds.length > 1 ? 'documents' : 'document'}, and I’ll help.
                  </p>

                  {/* Inline Action Icons */}
                  <div className="flex items-center space-x-4 pt-4 text-gray-400 border-t border-gray-100">
                    <button className="hover:text-gray-600 transition p-1.5 rounded hover:bg-gray-50 cursor-pointer" title="Copy summary text">
                      <Copy className="h-4.5 w-4.5" />
                    </button>
                    <button className="hover:text-gray-600 transition p-1.5 rounded hover:bg-gray-50 cursor-pointer" title="This was helpful">
                      <ThumbsUp className="h-4.5 w-4.5" />
                    </button>
                    <button className="hover:text-gray-600 transition p-1.5 rounded hover:bg-gray-50 cursor-pointer" title="This was not helpful">
                      <ThumbsDown className="h-4.5 w-4.5" />
                    </button>
                  </div>
                </div>
              )
            ) : (
              messages.map((msg) => (
                <div 
                  key={msg.id}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div className={`max-w-[85%] px-5 py-4 rounded-2xl shadow-sm border ${
                    msg.role === 'user'
                      ? 'bg-blue-600 border-blue-600 text-white font-medium shadow-md'
                      : 'bg-white border-gray-150 text-gray-800'
                  }`}>
                    {msg.role === 'user' ? (
                      <p className="whitespace-pre-wrap leading-relaxed text-[15px]">{msg.content}</p>
                    ) : (
                      renderMessageContent(msg)
                    )}
                    <span className={`block text-[9px] mt-2 text-right ${
                      msg.role === 'user' ? 'text-blue-200' : 'text-gray-400'
                    }`}>
                      {parseDate(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </div>
              ))
            )}
            <div ref={chatBottomRef} />
          </div>

          {/* User Input controls */}
          <div className="p-5 border-t border-gray-150 bg-white shrink-0 shadow-inner">
            <form onSubmit={handleSendMessage} className="max-w-2xl mx-auto relative flex items-center bg-[#F4F4F5] border border-gray-200 rounded-full px-5 py-3 shadow-sm focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition duration-200">
              <button
                type="button"
                className="p-1 text-gray-400 hover:text-gray-600 transition shrink-0 mr-2 rounded-full hover:bg-gray-200 cursor-pointer flex items-center justify-center leading-none"
                title="Add attachment or document"
              >
                <span className="text-xl font-medium leading-none">+</span>
              </button>
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder="Ask a question or Use @ to mention a document"
                className="flex-1 bg-transparent border-0 focus:outline-none focus:ring-0 text-sm text-gray-800 placeholder-gray-400 pr-10"
              />
              <button
                type="submit"
                disabled={!inputText.trim() || sendingMessage}
                className="absolute right-2.5 p-2 bg-gray-900 hover:bg-gray-800 text-white rounded-full disabled:opacity-20 transition duration-150 active:scale-95 shrink-0 cursor-pointer flex items-center justify-center"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
            {selectedDocIds.length > 0 && (
              <div className="mt-2.5 text-center flex items-center justify-center space-x-1.5">
                <Sparkles className="h-3.5 w-3.5 text-green-500 animate-pulse" />
                <span className="text-[10px] font-bold text-gray-500 tracking-wide uppercase">
                  AI Context Reference: {selectedDocIds.length} Selected file(s)
                </span>
              </div>
            )}
          </div>
        </div>

        {/* 3. Draggable Resizer Handle */}
        <div
          onMouseDown={handleMouseDown}
          className="w-[6px] shrink-0 cursor-col-resize flex items-center justify-center relative z-10 group hover:bg-blue-100/50 transition-colors duration-150"
        >
          <div className="h-full w-[1px] bg-gray-200 group-hover:bg-blue-400 transition-colors duration-150" />
          <div className="absolute h-8 w-5 bg-white border border-gray-200 rounded-md flex items-center justify-center shadow-md text-gray-400 group-hover:text-blue-500 group-hover:border-blue-300 transition-all duration-150">
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 9l-3 3m0 0l3 3m-3-3h14m0 0l-3-3m3 3l-3 3" />
            </svg>
          </div>
        </div>

        {/* 4. RIGHT PANEL: Side-by-side Document Viewer with Multi-document Selection Sidebar strip */}
        <div style={{ width: `${100 - splitRatio}%` }} className="flex flex-col bg-white h-full overflow-hidden shrink-0">
          <div className="flex-1 flex flex-row overflow-hidden h-full">
            {/* Main PDF Viewer Column */}
            <div className="flex-1 flex flex-col h-full overflow-hidden min-w-0">
              {activeDocumentId ? (
                <div className="flex flex-col h-full bg-white">
                  {/* Document Viewer Header Bar */}
                  <div className="px-5 py-3 border-b border-gray-200 flex items-center justify-end bg-white shrink-0">
                    {/* Page counter & navigation arrows */}
                    <div className="flex items-center space-x-3 text-xs font-semibold text-gray-500">
                      <span>Page</span>
                      <span className="px-2.5 py-1 bg-gray-50 border border-gray-200 rounded text-gray-800 font-bold">{activePage}</span>
                      <span>of</span>
                      <span>{documents.find(d => d.id === activeDocumentId)?.total_pages || 1}</span>
                      
                      <div className="flex items-center space-x-1 pl-2">
                        <button 
                          disabled={activePage <= 1}
                          onClick={() => {
                            setActivePage(prev => Math.max(1, prev - 1));
                            setRefreshViewerKey(prev => prev + 1);
                          }}
                          className="p-1 hover:bg-gray-100 rounded cursor-pointer disabled:opacity-30"
                        >
                          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                          </svg>
                        </button>
                        <button 
                          disabled={activePage >= (documents.find(d => d.id === activeDocumentId)?.total_pages || 1)}
                          onClick={() => {
                            setActivePage(prev => Math.min(documents.find(d => d.id === activeDocumentId)?.total_pages || 1, prev + 1));
                            setRefreshViewerKey(prev => prev + 1);
                          }}
                          className="p-1 hover:bg-gray-100 rounded cursor-pointer disabled:opacity-30"
                        >
                          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  </div>
                  
                  {/* Unified PDF Document Viewer iframe */}
                  <div className="flex-1 bg-gray-100 relative">
                    <iframe
                      key={`${activeDocumentId}_${activePage}_${refreshViewerKey}`}
                      src={getViewerUrl()}
                      className="w-full h-full border-0 absolute inset-0"
                      title="FileGuru Document Reader"
                      style={{ pointerEvents: isDragging ? 'none' : 'auto' }}
                    />
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-center p-8 bg-gray-50 text-gray-400 space-y-4">
                  <div className="h-16 w-16 bg-white border border-gray-150 rounded-2xl flex items-center justify-center shadow-sm text-gray-300">
                    <FileText className="h-8 w-8" />
                  </div>
                  <div>
                    <p className="text-base font-semibold text-gray-700">No active document</p>
                    <p className="text-xs max-w-xs mt-1">Select a document from the sidebar strip or click inline citation page badges in the chat workspace to open the viewer.</p>
                  </div>
                </div>
              )}
            </div>

            {/* Selected Documents Sidebar Strip (Far Right) */}
            {selectedDocIds.length > 0 && (
              <div className="w-[88px] shrink-0 border-l border-gray-200 bg-[#FBFBFB] flex flex-col items-center py-4 space-y-4 overflow-y-auto z-10 shadow-inner">
                {selectedDocIds.map(docId => {
                  const doc = documents.find(d => d.id === docId);
                  if (!doc) return null;
                  const isActive = activeDocumentId === docId;
                  return (
                    <button
                      key={docId}
                      onClick={() => {
                        setActiveDocumentId(docId);
                        setActivePage(1);
                      }}
                      className={`w-[70px] p-2 rounded-xl flex flex-col items-center justify-center text-center transition duration-200 border cursor-pointer ${
                        isActive
                          ? 'border-blue-500 bg-white shadow-md ring-1 ring-blue-500/10'
                          : 'border-transparent hover:border-gray-200 hover:bg-gray-100'
                      }`}
                      title={doc.filename}
                    >
                      {/* PDF Graphic Icon Box */}
                      <div className={`h-11 w-11 rounded-lg flex items-center justify-center relative mb-1.5 ${
                        isActive ? 'bg-blue-50' : 'bg-gray-200/60'
                      }`}>
                        <FileText className={`h-6 w-6 ${isActive ? 'text-blue-600' : 'text-gray-500'}`} />
                        <span className="absolute bottom-0.5 bg-red-500 text-[6.5px] text-white font-extrabold px-1 py-0.2 rounded-sm uppercase tracking-wider scale-90">{doc.file_type}</span>
                      </div>
                      
                      {/* File Label */}
                      <span className={`text-[9.5px] font-bold line-clamp-2 px-0.5 leading-tight ${
                        isActive ? 'text-blue-600' : 'text-gray-500'
                      }`}>
                        {doc.filename}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
