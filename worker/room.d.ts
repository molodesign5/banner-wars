import { DurableObject } from 'cloudflare:workers';
import { RoomCore } from '../src/shared/room-core.js';
export declare class Room extends DurableObject {
    sockets: Map<any, any>;
    core: RoomCore;
    constructor(ctx: any, env: any);
    fetch(request: any): Promise<Response>;
    webSocketMessage(ws: any, message: any): Promise<void>;
    webSocketClose(ws: any, code: any): Promise<void>;
    webSocketError(ws: any): Promise<void>;
    _drop(ws: any): void;
    alarm(): Promise<void>;
}
//# sourceMappingURL=room.d.ts.map