/**
 * controllers/chat.controller.js
 * Auradime — Chat History Retrieval Controller
 *
 * APIs to fetch historical messages when a user boots up their app
 * (Before Socket.io dynamically pushes real-time events over the active pipe).
 */

const Message = require('../models/Message.model');
const Product = require('../models/Product.model');
const User = require('../models/User.model');
const mongoose = require('mongoose');

const PRODUCT_REFERENCE_SELECT = '_id name price images';

const roomHasSockets = async (io, room) => {
  if (!io || !room) return false;
  try {
    const sockets = await io.in(room.toString()).allSockets();
    return sockets.size > 0;
  } catch (_e) {
    return Boolean(io.sockets?.adapter?.rooms?.get(room.toString())?.size);
  }
};

const scheduleRealtimeDelivery = (io, message) => {
  if (!io || !message) return;

  if (typeof io.deliverChatMessage === 'function') {
    io.deliverChatMessage(message).catch((error) => {
      console.error('[Chat] Delivery scheduling failed:', error);
    });
    return;
  }

  // Used only when Socket.IO has not completed its normal bootstrap.
  const receiverId = (message.receiver_id?._id || message.receiver_id)?.toString();
  const senderId = (message.sender_id?._id || message.sender_id)?.toString();
  if (receiverId) io.to(receiverId).emit('receive_message', message);
  if (senderId) io.to(senderId).emit('sent_message_echo', message);
};

const buildParticipantSnapshot = (user) => {
  if (!user?._id) return user;
  return {
    _id: user._id,
    name: user.name,
    avatar: user.avatar || null,
    role: user.role,
    branding: user.branding || {},
    is_online: user.is_online,
    last_seen: user.last_seen,
  };
};

const buildSenderNotificationData = (user) => {
  if (!user?._id) return null;
  // Keep this minimal — it goes into the web push payload (4 kB limit).
  // The full branding object is NOT needed for notification display.
  return {
    _id: user._id,
    name: user.branding?.store_name || user.name || 'Auradime User',
    avatar: user.avatar || user.branding?.logo || null,
    store_name: user.branding?.store_name || null,
  };
};

const sanitizeProductReference = (product) => {
  if (!product || typeof product !== 'object') return product || null;

  const source = product.toObject ? product.toObject() : product;
  return {
    _id: source._id,
    name: source.name,
    price: source.price,
    images: Array.isArray(source.images) && source.images.length > 0
      ? [source.images[0]]
      : [],
  };
};

const sanitizeMessageProductReference = (message) => {
  if (!message?.product_reference) return message;
  return {
    ...message,
    product_reference: sanitizeProductReference(message.product_reference),
  };
};

const buildRealtimeMessagePayload = async ({ messageDoc, sender, receiverId, productReference, clientId }) => {
  const payload = messageDoc?.toObject ? messageDoc.toObject() : { ...messageDoc };
  payload.sender_id = buildParticipantSnapshot(sender);
  payload.receiver_id = receiverId?.toString?.() || receiverId;

  if (productReference) {
    payload.product_reference = await Product.findById(productReference)
      .select(PRODUCT_REFERENCE_SELECT)
      .lean()
      .then(sanitizeProductReference)
      .catch(() => productReference);
  }

  if (clientId) payload.client_id = clientId;
  return payload;
};

// ─────────────────────────────────────────────
// @route   GET /api/chat/:userId
// @desc    Get conversation between current user and a target userId
// @access  Private
// ─────────────────────────────────────────────
const getConversation = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const page  = Math.max(1, parseInt(req.query.page)  || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 40);

    const userObjectId = new mongoose.Types.ObjectId(req.user._id);
    const partnerObjectId = new mongoose.Types.ObjectId(userId);

    // Cursor paging (?before=<messageId>): stable while new messages arrive, and no
    // count of the whole thread on every scroll. ?page= stays for older clients.
    if (req.query.before) {
      if (!mongoose.isValidObjectId(req.query.before)) return res.status(400).json({ success: false, message: 'Invalid cursor.' });
      const pair = { $or: [{ sender_id: userObjectId, receiver_id: partnerObjectId }, { sender_id: partnerObjectId, receiver_id: userObjectId }] };
      const anchor = await Message.findOne({ _id: req.query.before, ...pair }).select('createdAt').lean();
      if (!anchor) return res.status(400).json({ success: false, message: 'Invalid cursor.' });
      const older = await Message.find({
        ...pair,
        deleted_for: { $ne: userObjectId },
        $and: [{ $or: [{ createdAt: { $lt: anchor.createdAt } }, { createdAt: anchor.createdAt, _id: { $lt: anchor._id } }] }],
      })
        .populate('sender_id', 'name avatar role branding store_name is_online last_seen')
        .populate('receiver_id', 'name avatar role branding store_name is_online last_seen')
        .populate('product_reference', PRODUCT_REFERENCE_SELECT)
        .select('+starred_by')
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean();
      const has_more = older.length > limit;
      const page = older.slice(0, limit);
      return res.status(200).json({ success: true, count: page.length, data: { messages: page.map((m) => forViewer(sanitizeMessageProductReference(m), req.user._id)).reverse(), has_more, limit } });
    }

    const total = await Message.countDocuments({
      $or: [
        { sender_id: userObjectId, receiver_id: partnerObjectId },
        { sender_id: partnerObjectId, receiver_id: userObjectId },
      ],
      deleted_for: { $ne: userObjectId }
    });

    const messages = await Message.find({
      $or: [
        { sender_id: userObjectId, receiver_id: partnerObjectId },
        { sender_id: partnerObjectId, receiver_id: userObjectId },
      ],
      deleted_for: { $ne: userObjectId }
    })
      .populate('sender_id', 'name avatar role branding store_name is_online last_seen')
      .populate('receiver_id', 'name avatar role branding store_name is_online last_seen')
      .populate('product_reference', PRODUCT_REFERENCE_SELECT)
        .select('+starred_by')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    res.status(200).json({
      success: true,
      count: messages.length,
      data: {
        messages: messages.map((m) => forViewer(sanitizeMessageProductReference(m), req.user._id)).reverse(),
        total,
        page,
        limit,
        has_more: page * limit < total,
      }
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/chat
// @desc    Get a list of distinct active conversations for the Inbox
// @access  Private
// ─────────────────────────────────────────────
const getUserInbox = async (req, res, next) => {
  try {
    // Latest message per conversation partner. Only ids and dates flow through the
    // grouping (whole documents made it ~3x slower); the latest messages are then
    // loaded in one query. Uses the { sender_id/receiver_id, createdAt } indexes.
    const me = new mongoose.Types.ObjectId(req.user._id);
    const latest = await Message.aggregate([
      { $match: { $or: [{ sender_id: me }, { receiver_id: me }], deleted_for: { $ne: me } } },
      { $sort: { createdAt: -1 } },
      { $project: { sender_id: 1, receiver_id: 1, createdAt: 1 } },
      { $group: { _id: { $cond: [{ $eq: ['$sender_id', me] }, '$receiver_id', '$sender_id'] }, latestId: { $first: '$_id' }, at: { $first: '$createdAt' } } },
      { $sort: { at: -1 } },
    ]);
    const latestDocs = new Map((await Message.find({ _id: { $in: latest.map((l) => l.latestId) } }).lean()).map((m) => [m._id.toString(), m]));
    const inbox = latest.map((l) => ({ _id: l._id, latestMessage: latestDocs.get(l.latestId.toString()) })).filter((i) => i.latestMessage);

    const partnerIds = [];

    // Populate user identities securely across the aggregated items
    const populatedInbox = await Message.populate(inbox, {
      path: 'latestMessage.sender_id latestMessage.receiver_id',
      select: 'name avatar branding store_name role is_online last_seen',
      model: 'User', // Required inside Aggregation populates
    });

    populatedInbox.forEach((item) => {
      const msg = item.latestMessage;
      const senderId = msg?.sender_id?._id?.toString() || msg?.sender_id?.toString();
      const partner = senderId === req.user._id.toString() ? msg?.receiver_id : msg?.sender_id;
      const partnerId = partner?._id?.toString?.() || partner?.toString?.();
      if (partnerId) partnerIds.push(new mongoose.Types.ObjectId(partnerId));
    });

    const unreadRows = partnerIds.length
      ? await Message.aggregate([
          {
            $match: {
              receiver_id: new mongoose.Types.ObjectId(req.user._id),
              sender_id: { $in: partnerIds },
              read_status: false,
              // Exclude messages the user deleted for themselves — they should not count as unread
              deleted_for: { $nin: [new mongoose.Types.ObjectId(req.user._id)] },
            },
          },
          {
            $group: {
              _id: '$sender_id',
              count: { $sum: 1 },
            },
          },
        ])
      : [];

    const unreadCountMap = new Map(unreadRows.map((row) => [row._id.toString(), row.count]));

    // Format output mapping neatly to hide the complex Object groupings
    const activeChats = populatedInbox
      .filter((item) => {
        const msg = item.latestMessage;
        // Skip messages where user documents have been deleted/unpopulated
        return msg && msg.sender_id && msg.receiver_id;
      })
      .map((item) => {
        const msg = item.latestMessage;
        // Determine the "other user" reliably safely
        const senderId = msg.sender_id?._id?.toString() || msg.sender_id?.toString();
        const partner = senderId === req.user._id.toString()
          ? msg.receiver_id
          : msg.sender_id;

        const unreadCount = unreadCountMap.get(partner._id.toString()) || 0;

        return {
          partner,
          partnerName: partner.branding?.store_name || partner.name || 'Merchant',
          partnerAvatar: partner.avatar || partner.branding?.logo,
          snippet: inboxSnippet(msg),
          unread_count: unreadCount,
          read_status: unreadCount === 0,
          date: msg.createdAt,
        };
      });

    res.status(200).json({ success: true, count: activeChats.length, data: { activeChats } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   POST /api/chat
// @desc    Send a new message to a specific user
// @access  Private
// ─────────────────────────────────────────────
/** Quote snapshot for a reply; null if the message is not in this conversation or was deleted. */
const { forViewer, cleanAttachment, attachmentPreview } = require('../utils/chatMessage');

/** The line under a name in the inbox. */
const inboxSnippet = (msg) => msg.text || attachmentPreview(msg.attachment) || (msg.image_url ? '📷 Photo' : msg.product_reference ? '[Product Shared]' : '');

const buildReplySnapshot = async (replyToId, me, partner) => {
  if (!replyToId || !mongoose.isValidObjectId(replyToId) || !mongoose.isValidObjectId(partner)) return null;
  const original = await Message.findOne({
    _id: replyToId,
    $or: [{ sender_id: me, receiver_id: partner }, { sender_id: partner, receiver_id: me }],
    deleted_for: { $ne: me },
    deleted_everyone: { $ne: true },
  }).select('sender_id text image_url product_reference attachment').lean();
  if (!original) return null;
  return {
    message_id: original._id,
    sender_id: original.sender_id,
    text: String(original.text || attachmentPreview(original.attachment) || '').slice(0, 160),
    has_image: Boolean(original.image_url),
    has_product: Boolean(original.product_reference),
  };
};

const sendMessage = async (req, res, next) => {
  try {
    const { receiver_id, text, product_reference, metadata, image_url, client_id } = req.body;
    const attachment = cleanAttachment(req.body.attachment);
    const forwarded = req.body.forwarded === true;

    if (!receiver_id) {
      return res.status(400).json({ success: false, message: 'Receiver ID is required.' });
    }
    if (req.body.attachment && !attachment) {
      return res.status(400).json({ success: false, message: 'That attachment cannot be sent.' });
    }
    const reply_to = req.body.reply_to ? await buildReplySnapshot(req.body.reply_to, req.user._id, receiver_id) : null;
    if (req.body.reply_to && !reply_to) {
      return res.status(400).json({ success: false, message: 'The message you are replying to is no longer available.' });
    }

    console.log(`[API] 📨 sendMessage: ${req.user._id} -> ${receiver_id}`);

    const io = req.app.get('io');
    const receiverRoom = receiver_id.toString();
    const senderRoom = req.user._id.toString();

    // Run independent operations in parallel to eliminate sequential round-trips:
    //  a) receiver online check  b) product reference lookup
    const [socketOnline, productDoc] = await Promise.all([
      roomHasSockets(io, receiverRoom),
      product_reference
        ? Product.findById(product_reference)
            .select(PRODUCT_REFERENCE_SELECT)
            .lean()
            .then(sanitizeProductReference)
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    // In PM2 cluster mode the Redis adapter may not yet have learned about sockets
    // connected before it was installed, so roomHasSockets can return 0 even when
    // the receiver is active on another worker.  Fall back to the DB is_online flag
    // (set by the socket connect handler) to avoid sending unnecessary push
    // notifications to users who are already receiving the message via socket.
    let receiverOnline = socketOnline;
    if (!receiverOnline) {
      const dbReceiver = await User.findById(receiver_id)
        .select('is_online last_seen').lean().catch(() => null);
      if (dbReceiver?.is_online === true && dbReceiver?.last_seen) {
        receiverOnline = (Date.now() - new Date(dbReceiver.last_seen).getTime()) < 90_000;
      }
    }

    // Atomically create or find an existing message for this client_id.
    // findOneAndUpdate with $setOnInsert + upsert is a single atomic MongoDB operation —
    // no two concurrent requests can both insert a document with the same client_id.
    let message;
    let isExisting = false;

    if (client_id) {
      const rawResult = await Message.findOneAndUpdate(
        { sender_id: req.user._id, client_id },
        {
          $setOnInsert: {
            actor_id: req.actor?._id || req.user._id,
            sender_id: req.user._id,
            receiver_id,
            text: text || null,
            product_reference: product_reference || null,
            metadata: metadata || null,
            image_url: image_url || null,
            reply_to,
            attachment,
            forwarded,
            delivered_status: false,
            client_id,
          },
        },
        // includeResultMetadata (Mongoose 8+/9) replaced the deprecated rawResult option.
        // It returns { value: <doc>, lastErrorObject: { updatedExisting, upserted }, ok }.
        { upsert: true, returnDocument: 'after', includeResultMetadata: true, setDefaultsOnInsert: true }
      );
      message = rawResult.value;
      isExisting = rawResult.lastErrorObject?.updatedExisting === true;
    } else {
      message = await Message.create({
        sender_id: req.user._id,
        receiver_id,
        text,
        product_reference: product_reference || null,
        metadata: metadata || null,
        image_url: image_url || null,
        reply_to,
        attachment,
        forwarded,
        // Presence alone is not delivery; wait for a receipt from the client.
        delivered_status: false,
        client_id: null,
      });
    }

    // Idempotent: offline-queue retry — return the already-saved message
    if (isExisting) {
      console.log(`[API] ♻️  Duplicate client_id ${client_id} — returning existing message`);
      const existingPayload = {
        ...(message.toObject ? message.toObject() : message),
        sender_id: buildParticipantSnapshot(req.user),
        receiver_id: receiver_id.toString(),
        client_id: client_id || null,
        product_reference: productDoc || (message.product_reference ? { _id: message.product_reference } : null),
      };
      if (!message.delivered_status) scheduleRealtimeDelivery(io, existingPayload);
      return res.status(201).json({ success: true, data: { message: existingPayload } });
    }

    // Build the realtime payload from data already in memory — no extra DB round-trip.
    // req.user is populated by auth middleware; productDoc was fetched in parallel above.
    const messagePayload = {
      ...message.toObject(),
      sender_id: buildParticipantSnapshot(req.user),
      receiver_id: receiver_id.toString(),
      client_id: client_id || null,
      product_reference: productDoc || null,
    };

    // Emit to receiver and sender immediately after the DB write
    if (io) {
      const receiverCount = io.sockets.adapter.rooms.get(receiverRoom)?.size || 0;
      const senderCount   = io.sockets.adapter.rooms.get(senderRoom)?.size || 0;
      console.log(`[API] 📤 Broadcasting via socket - receiver room: ${receiverRoom} (${receiverCount} connected), sender room: ${senderRoom} (${senderCount} connected)`);

      scheduleRealtimeDelivery(io, messagePayload);

      console.log(`✅ [API] Message broadcast: ${req.user._id} -> ${receiver_id}`);
    } else {
      console.warn(`⚠️ [API] IO instance not available, socket events not emitted`);
    }

    // Always send push for chat messages so the receiver gets an OS notification
    // whenever they are backgrounded or their screen is off, even if their socket
    // is still technically connected.  The service worker decides whether to show
    // the OS banner (no visible tab) or just forward to the in-app handler (visible tab).
    // Skip push only when the receiver is confirmed online AND actively viewing THIS chat,
    // which the SW / client-side handler already suppresses on its own.
    (async () => {
      try {
        const { sendNotification } = require('../utils/notifier');
        const senderName = req.user.branding?.store_name || req.user.name || 'Someone';
        const senderAvatar = req.user.avatar || null;
        const senderData = buildSenderNotificationData(req.user);

        let body;
        if (text && text.trim()) {
          // Trim to 100 chars for a cleaner banner — long texts get cut at 97
          body = text.length > 100 ? text.slice(0, 97) + '…' : text;
        } else if (attachment) {
          body = attachmentPreview(attachment);
        } else if (image_url) {
          body = '📷 Photo';
        } else if (product_reference) {
          body = '📦 Product';
        } else {
          body = '💬 New message';
        }

        // Sanitize base URL so the email link is never localhost
        const chatBaseUrl = /localhost|127\.0\.0\.1/.test(process.env.WEB_CLIENT_URL || '')
          ? 'https://auradime.com'
          : (process.env.WEB_CLIENT_URL || 'https://auradime.com').replace(/\/+$/, '');

        console.log(`[API] 🔔 Push: sending notification to ${receiver_id} (message ${message._id}, receiverOnline=${receiverOnline})`);

        const notifResult = await sendNotification(req.app, receiver_id, {
          title: senderName,
          message: body,
          type: 'message',
          senderAvatar,
          metadata: {
            sender_id: req.user._id,
            senderData,
            link: `/chat?vendorId=${req.user._id}`,
          },
          emailLink: `${chatBaseUrl}/chat?vendorId=${req.user._id}`,
        });

        console.log(`[API] 🔔 Push result for ${receiver_id}:`, notifResult ? 'sent' : 'failed');
      } catch (err) {
        console.error(`❌ [Notifier] Dispatch failed:`, err?.message || err);
      }
    })();

    res.status(201).json({ success: true, data: { message: messagePayload } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   PATCH /api/chat/read/:userId
// @desc    Mark all messages from userId to current user as read
// @access  Private
// ─────────────────────────────────────────────
const markAsRead = async (req, res, next) => {
  try {
    const { userId } = req.params;
    await Message.updateMany(
      { sender_id: userId, receiver_id: req.user._id, read_status: false },
      { read_status: true, delivered_status: true }
    );

    // Emit socket event so tabs sync up AND so the sender sees blue ticks update live
    const io = req.app.get('io');
    if (io) {
      // Notify the reader's own tabs (multi-tab sync)
      io.to(req.user._id.toString()).emit('messages_read', { partnerId: userId });
      // ✅ Notify the original sender so their blue ticks turn green instantly
      io.to(userId.toString()).emit('messages_read', { partnerId: req.user._id.toString() });
    }

    res.status(200).json({ success: true, message: 'Messages marked as read.' });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/chat/admin/all
// @desc    Admin: get all chat messages (latest first)
// @access  Private/Admin
// ─────────────────────────────────────────────
const getAllMessagesAdmin = async (req, res, next) => {
  try {
    const { userA, userB } = req.query;
    const page  = Math.max(1, parseInt(req.query.page)  || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 40);

    let query = {};

    if (userA && userB) {
      query = {
        $or: [
          { sender_id: userA, receiver_id: userB },
          { sender_id: userB, receiver_id: userA }
        ]
      };
    }

    // Admin sees ALL messages including deleted ones (no deleted_for filter)
    const total = await Message.countDocuments(query);
    const messages = await Message.find(query)
      .populate('sender_id', 'name avatar role email branding is_online last_seen')
      .populate('receiver_id', 'name avatar role email branding is_online last_seen')
      .populate('product_reference', PRODUCT_REFERENCE_SELECT)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    res.status(200).json({
      success: true,
      count: messages.length,
      data: {
        messages: messages.map((m) => forViewer(sanitizeMessageProductReference(m), req.user._id)).reverse(),
        total,
        page,
        limit,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/chat/admin/inbox
// @desc    Admin: Get all distinct conversations system-wide
// @access  Private/Admin
// ─────────────────────────────────────────────
const getSystemWideInbox = async (req, res, next) => {
  try {
    const inbox = await Message.aggregate([
      {
        $sort: { createdAt: -1 },
      },
      {
        $group: {
          _id: {
            $cond: [
              { $gt: ['$sender_id', '$receiver_id'] },
              { a: '$sender_id', b: '$receiver_id' },
              { a: '$receiver_id', b: '$sender_id' },
            ],
          },
          latestMessage: { $first: '$$ROOT' },
        },
      },
      {
        $sort: { 'latestMessage.createdAt': -1 },
      },
    ]);

    const populatedInbox = await Message.populate(inbox, {
      path: 'latestMessage.sender_id latestMessage.receiver_id',
      select: 'name avatar branding store_name role is_online last_seen',
      model: 'User',
    });

    const activeChats = populatedInbox
      .filter((item) => item.latestMessage && item.latestMessage.sender_id && item.latestMessage.receiver_id)
      .map((item) => {
        const msg = item.latestMessage;
        const senderId = msg.sender_id?._id?.toString() || msg.sender_id?.toString();
        
        // For admin, we show both but pick one as "primary" for the list UI
        return {
          _id: `${item._id.a}_${item._id.b}`,
          partner: msg.sender_id,
          partnerB: msg.receiver_id,
          snippet: inboxSnippet(msg),
          date: msg.createdAt,
          isSystemWide: true
        };
      });

    res.status(200).json({ success: true, count: activeChats.length, data: { activeChats } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   DELETE /api/chat/message/:messageId
// @desc    Delete a message (for me or for everyone)
// @access  Private
// ─────────────────────────────────────────────
const deleteMessage = async (req, res, next) => {
  try {
    const { messageId } = req.params;
    const type = req.body?.type || req.query.type || 'me'; // 'me' or 'everyone', supports body or query param

    const message = await Message.findById(messageId);
    if (!message) {
      return res.status(404).json({ success: false, message: 'Message not found.' });
    }

    const isSender = message.sender_id.toString() === req.user._id.toString();
    const isReceiver = message.receiver_id.toString() === req.user._id.toString();

    if (!isSender && !isReceiver) {
      return res.status(403).json({ success: false, message: 'Not authorized to delete this message.' });
    }

    if (type === 'everyone') {
      if (!isSender) {
        return res.status(403).json({ success: false, message: 'Only the sender can delete a message for everyone.' });
      }

      message.text = 'This message was deleted';
      message.product_reference = null;
      message.image_url = null;
      message.attachment = null;
      message.reactions = [];
      message.deleted_everyone = true;
      await message.save();

      const io = req.app.get('io');
      if (io) {
        io.to(message.sender_id.toString()).emit('message_deleted', { messageId, deletedFor: 'everyone', text: 'This message was deleted' });
        io.to(message.receiver_id.toString()).emit('message_deleted', { messageId, deletedFor: 'everyone', text: 'This message was deleted' });
      }
    } else {
      const userObjectId = new mongoose.Types.ObjectId(req.user._id);
      const isAlreadyDeleted = message.deleted_for.some(id => id.toString() === userObjectId.toString());
      if (!isAlreadyDeleted) {
        message.deleted_for.push(userObjectId);
        await message.save();
      }

      const io = req.app.get('io');
      if (io) {
        io.to(req.user._id.toString()).emit('message_deleted', { messageId, deletedFor: 'me' });
      }
    }

    res.status(200).json({ success: true, message: 'Message deleted successfully.' });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getConversation,
  getUserInbox,
  sendMessage,
  markAsRead,
  getAllMessagesAdmin,
  getSystemWideInbox,
  deleteMessage,
};
