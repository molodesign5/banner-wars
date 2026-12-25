export declare const root: string;
export declare function bootPage(file: any, { canvasW, canvasH }?: {
    canvasH?: number;
    canvasW?: number;
}): Promise<{
    window: any;
    document: any;
    errors: any[];
}>;
export declare function makeChecker(): {
    ok: (c: any, m: any) => void;
    state: {
        failed: number;
    };
    done(label: any): never;
};
export declare const sleep: (ms: any) => Promise<any>;
//# sourceMappingURL=jsdom-env.d.mts.map