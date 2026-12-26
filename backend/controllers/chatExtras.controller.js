/**
 * WhatsApp-style message actions: react, edit, star, search.
 * Every action is limited to the two people in the conversation.
 */
const mongoose = require('mongoose');
const Message = require('../models/Message.model');
const { forViewer, escapeRegex } = require('../utils/chatMessage');

const EDIT_WINDOW_MS = 15 * 60 * 1000;
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/** Both people in the conversation see the change live. */
const emitToPair = (req, message, event, payload) => {
  const io = req.app.get('io');
  if (!io) return;
  io.to(message.sender_id.toString()).emit(event, payload);
  io.to(message.receiver_id.toString()).emit(event, payload);
};

/** The message, if the caller is in its conversation and has not deleted it. */
const loadMine = async (req, res) => {
  const me = String(req.user._id);
  const { messageId } = req.params;
  const message = mongoose.isValidObjectId(messageId) ? await Message.findById(messageId).select('+starred_by') : null;
  const inConversation = message && [String(message.sender_id), String(message.receiver_id)].includes(me);
  if (!inConversation || (message.deleted_for || []).some((id) => String(id) === me)) {
    res.status(404).json({ success: false, message: 'Message not found.' });
    return null;
  }
  if (message.deleted_everyone) {
    res.status(400).json({ success: false, message: 'This message was deleted.' });
    return null;
  }
  return message;
};

/** POST /chat/message/:messageId/react  { emoji }   (empty removes yours) */
const reactToMessage = async (req, res, next) => {
  try {
    const emoji = String(req.body?.emoji || '');
    if (emoji && !REACTIONS.includes(emoji)) return res.status(400).json({ success: false, message: 'That reaction is not available.' });
    const message = await loadMine(req, res);
    if (!message) return undefined;
    // Two atomic steps, so both people reacting at once never lose a reaction.
    await Message.updateOne({ _id: message._id }, { $pull: { reactions: { user_id: req.user._id } } });
    if (emoji) await Message.updateOne({ _id: message._id }, { $push: { reactions: { user_id: req.user._id, emoji, at: new Date() } } });
    const fresh = await Message.findById(message._id).select('reactions').lean();
    const payload = { messageId: String(message._id), reactions: fresh?.reactions || [] };
    emitToPair(req, message, 'message_reaction', payload);
    return res.json({ success: true, data: payload });
  } catch (error) {
    return next(error);
  }
};

/** PATCH /chat/message/:messageId  { text }   (sender only, within 15 minutes) */
const editMessage = async (req, res, next) => {
  try {
    const text = String(req.body?.text || '').trim().slice(0, 4000);
    if (!text) return res.status(400).json({ success: false, message: 'The message cannot be empty.' });
    const message = await loadMine(req, res);
    if (!message) return undefined;
    if (String(message.sender_id) !== String(req.user._id)) return res.status(403).json({ success: false, message: 'Only the sender can edit a message.' });
    if (message.forwarded) return res.status(400).json({ success: false, message: 'Forwarded messages cannot be edited.' });
    if (!message.text) return res.status(400).json({ success: false, message: 'Only text can be edited.' });
    if (Date.now() - new Date(message.createdAt).getTime() > EDIT_WINDOW_MS) {
      return res.status(400).json({ success: false, message: 'Messages can only be edited for 15 minutes.' });
    }
    message.text = text;
    message.edited_at = new Date();
    await message.save();
    const payload = { messageId: String(message._id), text, edited_at: message.edited_at };
    emitToPair(req, message, 'message_edited', payload);
    return res.json({ success: true, data: payload });
  } catch (error) {
    return next(error);
  }
};

/** POST /chat/message/:messageId/star   (toggle; only you see it) */
const toggleStar = async (req, res, next) => {
  try {
    const message = await loadMine(req, res);
    if (!message) return undefined;
    const starred = !(message.starred_by || []).some((id) => String(id) === String(req.user._id));
    await Message.updateOne({ _id: message._id }, starred ? { $addToSet: { starred_by: req.user._id } } : { $pull: { starred_by: req.user._id } });
    return res.json({ success: true, data: { messageId: String(message._id), starred } });
  } catch (error) {
    return next(error);
  }
};

/** GET /chat/:userId/search?q=…&starred=1   (newest first, up to 50) */
const searchConversation = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) return res.status(400).json({ success: false, message: 'Invalid conversation.' });
    const q = String(req.query.q || '').trim().slice(0, 80);
    const starredOnly = req.query.starred === '1';
    if (!q && !starredOnly) return res.json({ success: true, data: { messages: [] } });
    const me = new mongoose.Types.ObjectId(String(req.user._id));
    const partner = new mongoose.Types.ObjectId(String(req.params.userId));
    const match = { $regex: escapeRegex(q), $options: 'i' };
    const found = await Message.find({
      $or: [{ sender_id: me, receiver_id: partner }, { sender_id: partner, receiver_id: me }],
      deleted_for: { $ne: me },
      deleted_everyone: { $ne: true },
      ...(starredOnly ? { starred_by: me } : {}),
      ...(q ? { $and: [{ $or: [{ text: match }, { 'attachment.name': match }] }] } : {}),
    }).select('sender_id receiver_id text image_url attachment createdAt starred_by').sort({ createdAt: -1 }).limit(50).lean();
    return res.json({ success: true, data: { messages: found.map((m) => forViewer(m, me)) } });
  } catch (error) {
    return next(error);
  }
};

module.exports = { reactToMessage, editMessage, toggleStar, searchConversation, REACTIONS, EDIT_WINDOW_MS };
