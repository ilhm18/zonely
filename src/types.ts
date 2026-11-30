export type GhostMode = 'live' | 'frozen' | 'hidden';

export interface CircleMember {
  id: string;
  username: string;
  name: string;
  avatarId: string;
  avatarPhotoUrl?: string | null;
  color: string;
  lat: number;
  lng: number;
  accuracy: number;
  speedKmh: number;
  heading: number;
  batteryLevel: number | null;
  isCharging: boolean;
  statusText: string;
  detectedPlaceName?: string | null;
  ghostMode: GhostMode;
  isOnline: boolean;
  lastUpdated: number;
}

export interface FriendRequest {
  id: string;
  fromId: string;
  fromName: string;
  fromUsername: string;
  fromAvatarId: string;
  fromAvatarPhotoUrl?: string | null;
  fromColor: string;
  toId: string;
  toName: string;
  toUsername: string;
  createdAt: number;
}

export interface SharedWaypoint {
  id: string;
  title: string;
  note: string;
  lat: number;
  lng: number;
  createdBy: string;
  createdByName: string;
  createdAt: number;
}

export interface CircleReaction {
  id: string;
  fromId: string;
  fromName: string;
  toId: string | 'all';
  emoji: string;
  label: string;
  timestamp: number;
}

export interface DirectMessage {
  id: string;
  fromId: string;
  fromName: string;
  fromColor: string;
  toId: string;
  toName: string;
  text: string;
  timestamp: number;
}

export interface UserSyncPayload {
  self: CircleMember;
  friends: CircleMember[];
  friendIds?: string[];
  incomingRequests: FriendRequest[];
  outgoingRequests: FriendRequest[];
  directMessages: DirectMessage[];
  waypoint: SharedWaypoint | null;
}
