import { useEffect, useState } from 'react'
import { ArrowLeft, Folder, HardDrive, LoaderCircle } from 'lucide-react'
import { closeDirectoryBrowser, listDirectoryNode, selectDirectoryNode, startDirectoryBrowser, type DirectoryBrowserListing, type DirectoryBrowserNode, type DirectoryBrowserSelection } from '../services/directoryBrowser'

interface Props { onSelect: (selection: DirectoryBrowserSelection) => void; onCancel: () => void }

export default function LocalDirectoryBrowser({ onSelect, onCancel }: Props) {
  const [sessionId, setSessionId] = useState(''), [roots, setRoots] = useState<DirectoryBrowserNode[]>([]), [listing, setListing] = useState<DirectoryBrowserListing | null>(null)
  const [loading, setLoading] = useState(true), [error, setError] = useState('')
  useEffect(() => { let stopped = false, activeSession = ''; void startDirectoryBrowser().then(session => { activeSession = session.sessionId; if (!stopped) { setSessionId(session.sessionId); setRoots(session.roots); setLoading(false); } }).catch(reason => { if (!stopped) { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false); } }); return () => { stopped = true; if (activeSession) void closeDirectoryBrowser(activeSession).catch(() => undefined); }; }, [])
  const open = async (nodeId: string) => { setLoading(true); setError(''); try { setListing(await listDirectoryNode(nodeId)); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setLoading(false); } }
  const choose = async () => { if (!listing) return; setLoading(true); setError(''); try { const selected = await selectDirectoryNode(listing.current.nodeId); if (sessionId) await closeDirectoryBrowser(sessionId).catch(() => undefined); setSessionId(''); onSelect(selected); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false); } }
  const back = () => { if (!listing?.current.parentNodeId) { setListing(null); return; } void open(listing.current.parentNodeId) }
  const entries = listing?.directories ?? roots
  return <section aria-label="本机目录浏览器" className="mt-4 rounded-lg border border-blue-500/30 bg-[#0d1117] p-3">
    <div className="flex items-center gap-2 border-b border-[#30363d] pb-2"><button onClick={back} disabled={!listing || loading} className="rounded border border-[#30363d] p-1.5 text-gray-400 disabled:opacity-30" title="返回上级"><ArrowLeft size={13} /></button><div className="min-w-0 flex-1"><span className="text-[9px] text-gray-600">当前位置</span><p className="truncate text-xs text-blue-300" title={listing?.current.displayPath}>{listing?.current.displayPath ?? '本机磁盘'}</p></div>{loading && <LoaderCircle size={14} className="animate-spin text-blue-400" />}</div>
    <div className="mt-2 min-h-[320px] max-h-[52vh] space-y-1 overflow-y-auto rounded border border-[#20262e] bg-[#090d12] p-2">{!loading && entries.map(item => <button key={item.nodeId} onClick={() => void open(item.nodeId)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs text-gray-300 hover:bg-white/5">{listing ? <Folder size={16} className="shrink-0 text-yellow-400" /> : <HardDrive size={16} className="shrink-0 text-blue-400" />}<span className="min-w-0 flex-1 truncate">{item.name}</span><span className="truncate text-[9px] text-gray-700">{item.displayPath}</span></button>)}{!loading && !entries.length && <p className="py-16 text-center text-xs text-gray-600">当前目录没有可进入的子目录</p>}</div>
    {listing?.truncated && <p className="mt-2 text-[10px] text-yellow-400">仅显示前 {listing.maxEntries} 个目录，请选择更具体的上级目录。</p>}{error && <p className="mt-2 rounded bg-red-500/5 p-2 text-[10px] text-red-300">{error}</p>}
    <div className="mt-3 flex justify-end gap-2"><button onClick={onCancel} disabled={loading} className="rounded border border-[#30363d] px-3 py-1.5 text-xs text-gray-400 disabled:opacity-40">关闭</button><button onClick={() => void choose()} disabled={!listing || loading} className="rounded bg-blue-600 px-3 py-1.5 text-xs text-white disabled:opacity-40">选择当前目录</button></div>
  </section>
}
