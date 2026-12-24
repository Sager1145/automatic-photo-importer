/** What most import and organization tests plan with: no folder backup, year, month and camera folders, one flat folder
 * per camera. `changes` holds what one test is about. */
const usual=()=>({backup:false as const,template:'{year}/{yyyymm}/{camera}',layout:'flat' as const,unknownRules:{}});
type Usual=ReturnType<typeof usual>;
export const planOptions=<T extends object=Record<never,never>>(changes?:T)=>({...usual(),...changes}) as unknown as Omit<Usual,keyof T>&T;
