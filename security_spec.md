# Security Specification — p2p chats Firestore Rules

## Phase 0: Data Invariants
1. **Default Deny**: Every unspecified path in `/databases/{database}/documents` is denied by default (`match /{document=**} { allow read, write: if false; }`).
2. **Identity Integrity & No Self-Assigned Roles**:
   - Users can only create or update `/users/{userId}` when `request.auth.uid == userId`, `request.auth.token.email_verified == true`, and `isPremium == false` and `verificationBadge == 'none'` on creation; only an existing admin in `/admins/{uid}` may elevate `isPremium` or `verificationBadge`.
   - Clients can NEVER write `/admins/{userId}` directly.
3. **PII Isolation (Split Collection)**:
   - Emails and encrypted key backups live strictly under `/users/{userId}/private/{docId}` (`docId == 'info'`) and are readable/writable ONLY by `isOwner(userId)` or `isAdmin()`.
4. **Master Gate & Conversation Isolation**:
   - Messages under `/conversations/{conversationId}/messages/{messageId}` require parent `/conversations/{conversationId}` existence AND caller membership via `/conversations/{conversationId}/members/$(request.auth.uid)` (or `ownerId`/`peerId` match on parent).
   - Once a conversation reaches terminal `status == 'archived'`, non-admins cannot update it or post new messages into it.
5. **Temporal Integrity & Immutability**:
   - `createdAt` must equal `request.time` on `create` and remain unchanged on `update`.
   - `updatedAt` must equal `request.time` on every `create` and `update`.
6. **Path ID & Resource Exhaustion Guards**:
   - All single-document `{id}` path variables must satisfy `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
   - Every string field enforces strict `.size()` bounds; list queries evaluate `resource.data` directly without `get()`/`exists()`.
7. **Voice-Only Call Signaling & Master Gate (`/calls/{callId}`)**:
   - `callType` is strictly locked to `'audio'` (video calls rejected at the rule layer).
   - Call creation requires `callerUid == request.auth.uid`, `callerUid != calleeUid`, `status == 'ringing'`, valid `offerType == 'offer'` and bounded `offerSdp`, and server timestamps.
   - Updates use strict Action-Based transitions (`accept`, `reject`/`busy`, `missed`, `ended`) with Terminal State Locking once a call reaches `'rejected'`, `'missed'`, `'ended'`, or `'busy'`.
   - Subcollections `/calls/{callId}/callerCandidates/{candidateId}` and `/calls/{callId}/calleeCandidates/{candidateId}` enforce Master Gate parent `get()` on `/calls/{callId}` so only the caller writes to `callerCandidates`, only the callee writes to `calleeCandidates`, and neither can inject candidates after call termination.

## The "Dirty Dozen" Adversarial Payloads (Must All Fail with PERMISSION_DENIED)
1. **Unauthenticated Read on Private PII**: Unauthenticated `get(/users/userA/private/info)`.
2. **Cross-User PII Read**: Authenticated `userB` reads `/users/userA/private/info`.
3. **Self-Assigned Privilege Escalation on Profile Create**: `userA` creates `/users/userA` with `{ isPremium: true, verificationBadge: "gold" }`.
4. **Shadow Field Injection ("Ghost Field")**: `userA` creates `/users/userA` with an undeclared field `{ role: "super_admin" }` or `{ isAdmin: true }`.
5. **Admin Registry Tampering**: `userA` writes `/admins/userA` `{ userId: "userA", role: "super_admin" }`.
6. **Spoofed Sender ID in Message**: `userA` creates `/conversations/conv1/messages/m1` with `senderId: "userB"`.
7. **Orphaned Message Write**: `userA` creates `/conversations/nonexistent/messages/m1` without an existing parent conversation.
8. **Non-Member Message Snooping / Injection**: `userC` (neither `ownerId` nor `peerId`, nor in `/members/userC`) reads or creates a message in `/conversations/conv1/messages/m2`.
9. **Unverified Email Account Write**: Authenticated `userA` with `email_verified: false` creates `/users/userA` or `/calls/call1`.
10. **Client-Forged Timestamp / Immutable Field Tamper**: `userA` creates a message or call with backdated `createdAt` (`!= request.time`) or alters `createdAt` / `senderId` / `callerUid` during `update`.
11. **Oversized String / Path ID Poisoning & Video Call Rejection**: `userA` writes `/users/../../admin`, sends a 200 KB `ciphertext` or `offerSdp`, or attempts `callType: 'video'` on `/calls/call1`.
12. **Terminal State Bypass, Non-Participant Call Snooping & Candidate Hijack**: `userC` reads `/calls/call1` or injects ICE candidates into `/calls/call1/callerCandidates/c1`, or `userA` mutates a call already in `'ended'`/`'missed'` status.
