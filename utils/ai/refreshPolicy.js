// What a pull-to-refresh on the Malloya screen may do. It is READ-ONLY by construction: it never touches the conversation, the message box,
// the pending/failed message or the request id, and it never calls the chat function. So it cannot clear a conversation, resend a message,
// create another AI response, use up the daily allowance, interrupt an answer or duplicate a message.
//   usage    -> aiGetUsage (a read: remaining allowance, notices, learning/Luna availability)
//   history  -> aiListConversations (a read), only while the history list is open; replaces the LIST, never the open conversation
// While an answer is being produced (busy), or when the person cannot use the assistant or is offline, nothing is called at all.
export const planMalloyRefresh = ({ busy, allowed, online, historyOpen }) => {
  const can = !busy && !!allowed && !!online
  return { usage: can, history: can && !!historyOpen }
}
