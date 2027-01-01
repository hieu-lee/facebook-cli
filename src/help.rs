pub const HELP: &str = "fb: Facebook + Messenger CLI for LLMs. Drives its own headless Chrome; run `fb login` once.
Output: TSV, one record per line. Short refs (p3k9a post, c8x2f chat, u1abc profile) are accepted wherever that thing is expected.
<who>: me | name | @vanity | id | url | ref    <chat>: nickname | exact friend name | chat/profile ref | thread id | @handle | URL    <post>: ref | /path | url

READ
  feed [-n 10] [--refresh] [--full] [--urls]   next posts (scrolls on): ref, author, time, react/comment/share, text
  posts [who] [-n 10]                same, for a profile / page / group (/groups/ID)
  view <post> [-n 10]                by, stats, text, then c<TAB>author<TAB>time<TAB>text per comment
  profile [who]                      key<TAB>value lines
  friends [who] [-n 30]              name, ref, mutual friends
  groups [-n 100] [--urls]           groups you have joined: name, ref, privacy and size
  members <group> [-n 200] [--urls]  people in a group: name, ref, role or join info
  search <q> [--type top|posts|people|friends|photos|videos|pages|places|groups|events|marketplace] [--match text]... [-n 10]   top = All (default); friends = people narrowed by the Friends chip; rows carry a kind (post, profile, page, group, photo, video, event, place, listing); match visible clues
  stories <who> [--out dir] [-n N]  protected downloads, all visible stories by default
  photos <who> [--out dir] [-n 10 | --all]  protected profile-photo downloads
  Media output: d<TAB>directory, then numbered filenames; join them to form paths. Search names first and use a ref.
  notifs [-n 15]                     time, !=unread, text, ref
  requests [-n 20] | birthdays   friend requests / birthdays today and next: name, ref, details
  saved [-n 10]                      your saved things: ref or url, title, kind
MESSENGER
  chats [-n 20] [--unread] [name]    ref, flags(! unread, g group, e e2ee), time, name, preview
  read <chat> [-n 20]                `# date` lines, then `HH:MM sender: text` ([img] [file], {emoji} reactions)
  send <chat> <text> [--file path]... [--dry]   file or image, 25MB max each, one message per file then the text. Options BEFORE `--`; after `--` is text. Exact nickname or unique friend name (or use profile ref / @handle; --fuzzy for partial chat names)
  unsend <chat> [--match text] [--dry]   remove your newest loaded message (containing text) for everyone
  msgreact <chat> <like|love|care|haha|wow|sad|angry> [--match text] [--nth n]   react to the newest message (or the nth newest containing text)
  reply <chat> <text> --match text [--nth n] [--file path]...   reply to the (nth newest) message containing text (quotes it), then send like `send`
  unlock [-]                         once: restore end-to-end encrypted chats; PIN read from $FB_PIN or stdin
ACT
  post <text> [--img file]... [--video file]... [--to public|friends|me | --group <group>]   confirmed: posted<TAB>ref<TAB>path (pending<TAB>ref<TAB>path or pending: accepted, still publishing or held for a group admin; do not retry)
  post [<text>] --share <post> [--to ...]   share a post on your feed; text only
  comment <post> <text> [--reply <text of a comment>]
  react <post> [like|love|care|haha|wow|sad|angry|none] [--comment <text of a comment>]
  edit <post> <new text> | delete <post>   your own posts only
  save | unsave <post> [--dry]
  group-join <group>                 join a group (reports joined / requested; membership questions come back as questions<TAB>n then q<TAB>text lines)
  group-apply <group> <answer>...    join a group by answering its membership questions in order (a choice question takes the option text)
  group-leave <group>                leave a group (reports not-a-member; a pending request is left alone)
  friend-add <ref|url|@handle|id>    send a friend request (reports existing friends / pending requests)
  friend-accept | friend-decline | unfriend | follow | unfollow <ref|url|@handle|id> [--dry]   one at a time, idempotent; --dry only checks that it is possible
BROWSER (fallback; named tabs are separate from normal commands)
  page <name> open <url> | snapshot [filter]   bounded text + refs; max 6 pages
  page <name> stories [story-url]     experimental story page; blocks known seen requests
  page <name> click <ref> | fill <ref> <text> | key <Ctrl+a|Enter|...> | scroll <dx> <dy> | record <file.webm> [seconds [offset]] --force
  page <name> upload <ref> <files>... | eval <js> | cdp <method> <json> | shot <file> | close
  Form/editor values are omitted; use eval for explicit value reads.
  Refs expire on snapshot/navigation/action. ok means input dispatched, not saved; read back to confirm.
OTHER
  batch \"cmd\" \"cmd\" ...             run commands in parallel (or one per stdin line); output grouped under `## i cmd`
  login [--visible] [--from port|ws-url]   first run: copies your Chrome's Facebook session (one Allow click)
  --version | status | stop (daemon; hidden browser keeps running) | quit (daemon + hidden browser) | eval [url] <js> | shot <file> [url] | ax [url]
Env (read by the daemon when it starts: `fb quit` to apply a change): FB_TIMEOUT=sec per command (150), FB_PROFILE=dir (non-WSL), FB_CDP=port|ws-url (use your own Chrome).
Each command runs in its own tab: invoke several at once (shell & or batch) for concurrency.";

#[cfg(test)]
mod tests {
    #[test]
    fn help_has_no_merge_conflict_markers() {
        for line in super::HELP.lines() {
            for marker in ["<<<<<<<", "=======", ">>>>>>>"] {
                assert!(!line.starts_with(marker), "{line}");
            }
        }
    }
}
