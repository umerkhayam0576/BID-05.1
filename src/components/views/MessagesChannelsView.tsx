import React from 'react';
import { LiveMessages } from '../employee/live/LiveMessages';

interface MessagesChannelsViewProps {
  /** The company workspace whose chats are shown; without one the user is told to open one. */
  workspaceId?: string | null;
  myUserId?: string;
}

export const MessagesChannelsView: React.FC<MessagesChannelsViewProps> = ({ workspaceId = null, myUserId = '' }) => {
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider uppercase text-[#86948a] mb-1">
            <span>COLLABORATION</span>
            <span>/</span>
            <span>TEAM CHANNELS & DIRECT COMS</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] ml-1" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Messages & Operational Channels
          </h1>
          <p className="text-xs sm:text-sm text-[#86948a] mt-0.5">
            Group chats and direct messages with your team. Conversations with clients live on each project.
          </p>
        </div>
      </div>

      {workspaceId && myUserId ? (
        <LiveMessages workspaceId={workspaceId} myUserId={myUserId} />
      ) : (
        <div className="rounded border border-[#222a3d] bg-[#131b2e] p-3 text-xs text-[#86948a]">
          {workspaceId ? 'Loading your messages…' : 'Open a company workspace to use its messages.'}
        </div>
      )}
    </div>
  );
};
