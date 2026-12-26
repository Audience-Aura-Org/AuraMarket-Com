/**
 * routes/chat.routes.js
 * Auradime — Chat HTTP Routes
 */

const express = require('express');
const { reactToMessage, editMessage, toggleStar, searchConversation } = require('../controllers/chatExtras.controller');
const router = express.Router();

const { getConversation, getUserInbox, sendMessage, markAsRead, getAllMessagesAdmin, getSystemWideInbox, deleteMessage } = require('../controllers/chat.controller');

const { protect, restrictTo } = require('../middleware/auth.middleware');

// All chat routes require authentication (Any user role can chat)
router.use(protect);

// ── Admin-only Routes ──────────────────────────
router.get('/admin/all', restrictTo('admin'), getAllMessagesAdmin);
router.get('/admin/inbox', restrictTo('admin'), getSystemWideInbox);

// ── Operations ──────────────────────────────
router.get('/', getUserInbox);                 // List of all active distinct conversations
router.post('/', sendMessage);                // Send a new message
router.get('/:userId', getConversation);       // Historical loop between current user and the dynamically requested User ID
router.patch('/read/:userId', markAsRead);     // Mark all incoming messages from this user as read
router.post('/message/:messageId/react', reactToMessage);   // One emoji per person ('' removes it)
router.post('/message/:messageId/star', toggleStar);        // Private star, toggles
router.patch('/message/:messageId', editMessage);           // Sender, within 15 minutes
router.get('/:userId/search', searchConversation);          // ?q= and/or ?starred=1
router.delete('/message/:messageId', deleteMessage); // Delete single message for me or for everyone

module.exports = router;
