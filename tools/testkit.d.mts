import { RoomCore } from '../src/shared/room-core.js';
import { HostSession } from '../src/client/net/host-session.js';
import { RemoteSession } from '../src/client/net/remote-session.js';
import { RoomClient, RelayClientTransport, RelayHostHub } from '../src/client/net/relay.js';
import { FallbackClientTransport } from '../src/client/net/fallback.js';
export declare const sleep: (ms: any) => Promise<any>;
/** Sockets that talk to a RoomCore, like WebSockets would to the Durable Object. */
export declare class FakeNet {
    core: any;
    inFlight: number;
    n: number;
    sockets: Map<any, any>;
    constructor(core: any);
    socket(): {
        id: string;
        onmessage: any;
        onclose: any;
        closed: boolean;
        send(raw: any): void;
        close(): void;
    };
    _serverClose(id: any): void;
}
export declare class FakeRtcWorld {
    pcs: Map<any, any>;
    n: number;
    inFlight: number;
    blocked: boolean;
    maxMessage: number;
    delivered: number;
    pairs: any[];
    created: number;
    constructor();
    get RTCPeerConnection(): {
        new (cfg: any): {
            world: any;
            cfg: any;
            id: number;
            localDescription: any;
            remoteId: number;
            gotIce: boolean;
            dc: FakeChannel;
            connectionState: string;
            onicecandidate: any;
            ondatachannel: any;
            onconnectionstatechange: any;
            createDataChannel(label: any): FakeChannel;
            createOffer(): Promise<{
                type: string;
                sdp: string;
            }>;
            createAnswer(): Promise<{
                type: string;
                sdp: string;
            }>;
            setLocalDescription(d: any): Promise<void>;
            setRemoteDescription(d: any): Promise<void>;
            addIceCandidate(): Promise<void>;
            _maybeConnect(): void;
            connected: boolean;
            close(): void;
        };
    };
    /** Break every established connection (both ends see the channel close). */
    sever(): void;
}
declare class FakeChannel {
    world: any;
    label: any;
    readyState: string;
    peer: any;
    onopen: any;
    onclose: any;
    onmessage: any;
    constructor(world: any, label: any);
    send(data: any): void;
    close(): void;
}
export declare function settle(w: any, ms?: number): Promise<void>;
/** Polls until `cond()` is true (or throws), letting timers and crypto run. */
export declare function until(cond: any, what: any, ms?: number): Promise<void>;
export declare function makeWorld({ seats, clientCount, rtc, limits, hubOpts, clientOpts, maxRounds, seed }: {
    clientCount: any;
    clientOpts?: {};
    hubOpts?: {};
    limits?: {
        bucketCap: number;
        refillPerSec: number;
    };
    maxRounds?: number;
    rtc?: boolean;
    seats: any;
    seed?: number;
}): Promise<{
    hostId: {
        pubKey: string;
        sign(data: any): Promise<string>;
    };
    core: RoomCore;
    net: FakeNet;
    rtc: FakeRtcWorld;
    host: HostSession;
    hostRoom: RoomClient;
    hub: RelayHostHub;
    clients: any[];
    rooms: RoomClient[];
    sessions: HostSession[];
    clientOpts: {
        rtc: FakeRtcWorld;
        connectTimeoutMs: number;
    };
}>;
export declare function addClient(w: any, name: any, identity: any, opts?: {}): Promise<{
    id: any;
    room: RoomClient;
    rs: RemoteSession;
    transport: FallbackClientTransport | RelayClientTransport;
}>;
export {};
//# sourceMappingURL=testkit.d.mts.map