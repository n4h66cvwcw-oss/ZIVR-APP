import { query } from "./db";
import { getIO } from "./socket";

export async function emitMessageRemoved(chatId: string, messageId: string): Promise<void> {
  const payload = { chatId, messageId };
  const io = getIO();
  io?.to(`chat:${chatId}`).emit("message:removed", payload);
  const members = await query<{ user_id: string }>(
    `SELECT user_id FROM vm_chat_members WHERE chat_id = $1`,
    [chatId],
  );
  for (const member of members) {
    io?.to(`user:${member.user_id}`).emit("message:removed", payload);
  }
}

export function disconnectUser(userId: string): void {
  getIO()?.in(`user:${userId}`).disconnectSockets(true);
}
