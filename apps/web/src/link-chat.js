import { createContext } from "react";

// Which chat a message's links belong to (null on a shared page). Its own tiny module so the thread can
// provide it without pulling SmartLink.jsx and its popovers into the first load (bundle-budget.mjs).
export const LinkChat = createContext(null);
