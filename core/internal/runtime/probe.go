package runtime

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"math"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jarax/lila-code/core/internal/protocol"
)

func ProbeLocalAgents(agyBin, codexBin string) []protocol.LocalAgentStatus {
	var wg sync.WaitGroup
	var agy, codex protocol.LocalAgentStatus
	wg.Add(2)
	go func() {
		defer wg.Done()
		agy = probeAgy(agyBin)
	}()
	go func() {
		defer wg.Done()
		codex = probeCodex(codexBin)
	}()
	wg.Wait()
	return []protocol.LocalAgentStatus{agy, codex}
}

func probeAgy(bin string) protocol.LocalAgentStatus {
	now := time.Now().UTC()
	ver := runVersion(bin, "--version")
	if ver == "" {
		return protocol.LocalAgentStatus{
			Runtime:     protocol.RuntimeAgy,
			DisplayName: "Antigravity CLI (agy)",
			BinaryPath:  bin,
			Installed:   false,
			Available:   false,
			Models:      []protocol.LocalAgentModel{},
			InstallHint: "安装 Antigravity CLI 并在终端执行 `agy` 完成登录",
			Error:       "未找到可执行文件: " + bin,
			CheckedAt:   now,
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "models").Output()
	models := []protocol.LocalAgentModel{}
	if err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "Fetching") {
				continue
			}
			if id, disp, ok := strings.Cut(line, "\t"); ok {
				models = append(models, protocol.LocalAgentModel{
					ID:          strings.TrimSpace(id),
					DisplayName: strings.TrimSpace(disp),
				})
			}
		}
	}
	avail := len(models) > 0
	errMsg := ""
	if !avail {
		errMsg = "已安装但暂未获取到可用模型，请确认已登录 agy"
	}
	return protocol.LocalAgentStatus{
		Runtime:     protocol.RuntimeAgy,
		DisplayName: "Antigravity CLI (agy)",
		BinaryPath:  bin,
		Installed:   true,
		Available:   avail,
		Version:     ver,
		PlanLabel:   "Antigravity",
		Models:      models,
		InstallHint: "在终端运行 `agy` 登录 Google 账号后刷新",
		Error:       errMsg,
		CheckedAt:   now,
	}
}

func probeCodex(bin string) protocol.LocalAgentStatus {
	now := time.Now().UTC()
	ver := runVersion(bin, "--version")
	if ver == "" {
		return protocol.LocalAgentStatus{
			Runtime:     protocol.RuntimeCodex,
			DisplayName: "Codex CLI (codex)",
			BinaryPath:  bin,
			Installed:   false,
			Available:   false,
			Models:      []protocol.LocalAgentModel{},
			InstallHint: "安装 Codex CLI 并执行 `codex login` 授权套餐",
			Error:       "未找到可执行文件: " + bin,
			CheckedAt:   now,
		}
	}

	models, plan, err := probeCodexRPC(bin)
	if err != nil {
		return protocol.LocalAgentStatus{
			Runtime:     protocol.RuntimeCodex,
			DisplayName: "Codex CLI (codex)",
			BinaryPath:  bin,
			Installed:   true,
			Available:   false,
			Version:     ver,
			Models:      []protocol.LocalAgentModel{},
			InstallHint: "在终端运行 `codex login` 登录后刷新",
			Error:       err.Error(),
			CheckedAt:   now,
		}
	}
	return protocol.LocalAgentStatus{
		Runtime:     protocol.RuntimeCodex,
		DisplayName: "Codex CLI (codex)",
		BinaryPath:  bin,
		Installed:   true,
		Available:   len(models) > 0,
		Version:     ver,
		PlanLabel:   plan,
		Models:      models,
		InstallHint: "在终端运行 `codex login` 登录后刷新",
		CheckedAt:   now,
	}
}

func probeCodexRPC(bin string) ([]protocol.LocalAgentModel, string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, bin, "app-server", "--stdio")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, "", err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, "", err
	}
	if err := cmd.Start(); err != nil {
		return nil, "", err
	}
	defer func() {
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	reader := bufio.NewScanner(stdout)
	reader.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)

	write := func(v any) error {
		b, _ := json.Marshal(v)
		_, err := stdin.Write(append(b, '\n'))
		return err
	}

	_ = write(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"clientInfo":   map[string]any{"name": "lila-code", "title": "Lila Code", "version": protocol.Version},
			"capabilities": map[string]any{"experimentalApi": true},
		},
	})
	for reader.Scan() {
		var m map[string]any
		if json.Unmarshal(reader.Bytes(), &m) == nil {
			if id, ok := m["id"].(float64); ok && int(id) == 1 {
				break
			}
		}
	}

	_ = write(map[string]any{"jsonrpc": "2.0", "method": "initialized"})
	_ = write(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "model/list", "params": map[string]any{}})
	_ = write(map[string]any{"jsonrpc": "2.0", "id": 3, "method": "account/rateLimits/read"})

	models := []protocol.LocalAgentModel{}
	plan := ""
	gotModels, gotRL := false, false
	for reader.Scan() {
		var m map[string]any
		if json.Unmarshal(reader.Bytes(), &m) != nil {
			continue
		}
		id, ok := m["id"].(float64)
		if !ok {
			continue
		}
		switch int(id) {
		case 2:
			if res, ok := m["result"].(map[string]any); ok {
				if arr, ok := res["data"].([]any); ok {
					for _, raw := range arr {
						item, ok := raw.(map[string]any)
						if !ok {
							continue
						}
						if hidden, _ := item["hidden"].(bool); hidden {
							continue
						}
						mid, _ := item["id"].(string)
						isDefault, _ := item["isDefault"].(bool)
						var tiers []string
						if list, ok := item["serviceTiers"].([]any); ok {
							for _, v := range list {
								tier, _ := v.(map[string]any)
								if id, _ := tier["id"].(string); id != "" && id != "default" {
									tiers = append(tiers, id)
								}
							}
						}

						if mid == "" {
							continue
						}
						disp, _ := item["displayName"].(string)
						if disp == "" {
							disp = mid
						}
						desc, _ := item["description"].(string)
						defEff, _ := item["defaultReasoningEffort"].(string)
						var efforts []string
						if rawEffs, ok := item["supportedReasoningEfforts"].([]any); ok {
							for _, e := range rawEffs {
								if em, ok := e.(map[string]any); ok {
									if re, ok := em["reasoningEffort"].(string); ok {
										efforts = append(efforts, re)
									}
								}
							}
						}
						models = append(models, protocol.LocalAgentModel{
							ID: mid, IsDefault: isDefault, ServiceTiers: tiers,
							DisplayName:      disp,
							Description:      strings.TrimSpace(desc),
							SupportedEfforts: efforts,
							DefaultEffort:    defEff,
						})
					}
				}
			}
			gotModels = true
		case 3:
			if res, ok := m["result"].(map[string]any); ok {
				if rl, ok := res["rateLimits"].(map[string]any); ok {
					plan, _ = rl["planType"].(string)
				}
			}
			gotRL = true
		}
		if gotModels && gotRL {
			break
		}
	}
	return models, plan, nil
}

func CollectQuota(agyBin, codexBin string) protocol.QuotaSnapshot {
	var wg sync.WaitGroup
	var agy, codex protocol.RuntimeQuota
	wg.Add(2)
	go func() {
		defer wg.Done()
		agy = collectAgyQuota(agyBin)
	}()
	go func() {
		defer wg.Done()
		codex = collectCodexQuota(codexBin)
	}()
	wg.Wait()
	return protocol.QuotaSnapshot{Agy: agy, Codex: codex, UpdatedAt: time.Now().UTC()}
}

func collectAgyQuota(bin string) protocol.RuntimeQuota {
	now := time.Now().UTC()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "usage", "--json").Output()
	if err != nil {
		return protocol.RuntimeQuota{Runtime: protocol.RuntimeAgy, Available: false, Groups: []protocol.QuotaGroup{}, Error: err.Error(), FetchedAt: now}
	}
	return ParseAgyUsageJSON(out, now)
}

func ParseAgyUsageJSON(raw []byte, fetchedAt time.Time) protocol.RuntimeQuota {
	var root struct {
		Command struct {
			Data struct {
				Groups []struct {
					Name        string `json:"name"`
					Description string `json:"description"`
					Buckets     []struct {
						ID                string  `json:"id"`
						Name              string  `json:"name"`
						Window            string  `json:"window"`
						RemainingFraction float64 `json:"remaining_fraction"`
						ResetTime         string  `json:"reset_time"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	if err := json.Unmarshal(raw, &root); err != nil {
		return protocol.RuntimeQuota{Runtime: protocol.RuntimeAgy, Available: false, Groups: []protocol.QuotaGroup{}, Error: err.Error(), FetchedAt: fetchedAt}
	}
	groups := make([]protocol.QuotaGroup, 0, len(root.Command.Data.Groups))
	for _, g := range root.Command.Data.Groups {
		buckets := make([]protocol.QuotaBucket, 0, len(g.Buckets))
		for _, b := range g.Buckets {
			var rt *time.Time
			if t, err := time.Parse(time.RFC3339, b.ResetTime); err == nil && t.Unix() > 0 {
				utc := t.UTC()
				rt = &utc
			}
			frac := math.Max(0, math.Min(1, b.RemainingFraction))
			buckets = append(buckets, protocol.QuotaBucket{
				ID:                b.ID,
				Label:             b.Name,
				Window:            b.Window,
				RemainingFraction: frac,
				ResetTime:         rt,
			})
		}
		groups = append(groups, protocol.QuotaGroup{Name: g.Name, Description: g.Description, Buckets: buckets})
	}
	return protocol.RuntimeQuota{
		Runtime:   protocol.RuntimeAgy,
		Available: true,
		PlanLabel: "Antigravity",
		Groups:    groups,
		FetchedAt: fetchedAt,
	}
}

func collectCodexQuota(bin string) protocol.RuntimeQuota {
	now := time.Now().UTC()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, bin, "app-server", "--stdio")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return protocol.RuntimeQuota{Runtime: protocol.RuntimeCodex, Available: false, Groups: []protocol.QuotaGroup{}, Error: err.Error(), FetchedAt: now}
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return protocol.RuntimeQuota{Runtime: protocol.RuntimeCodex, Available: false, Groups: []protocol.QuotaGroup{}, Error: err.Error(), FetchedAt: now}
	}
	if err := cmd.Start(); err != nil {
		return protocol.RuntimeQuota{Runtime: protocol.RuntimeCodex, Available: false, Groups: []protocol.QuotaGroup{}, Error: err.Error(), FetchedAt: now}
	}
	defer func() {
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	reader := bufio.NewScanner(stdout)
	reader.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)
	write := func(v any) {
		b, _ := json.Marshal(v)
		_, _ = stdin.Write(append(b, '\n'))
	}
	write(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "initialize",
		"params": map[string]any{
			"clientInfo":   map[string]any{"name": "lila-code", "title": "Lila Code", "version": protocol.Version},
			"capabilities": map[string]any{"experimentalApi": true},
		},
	})
	for reader.Scan() {
		var m map[string]any
		if json.Unmarshal(reader.Bytes(), &m) == nil {
			if id, ok := m["id"].(float64); ok && int(id) == 1 {
				break
			}
		}
	}
	write(map[string]any{"jsonrpc": "2.0", "method": "initialized"})
	write(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read"})
	for reader.Scan() {
		var m map[string]any
		if json.Unmarshal(reader.Bytes(), &m) == nil {
			if id, ok := m["id"].(float64); ok && int(id) == 2 {
				res, _ := m["result"].(map[string]any)
				return ParseCodexRateLimits(res, now)
			}
		}
	}
	return protocol.RuntimeQuota{Runtime: protocol.RuntimeCodex, Available: false, Groups: []protocol.QuotaGroup{}, Error: "no rateLimits response", FetchedAt: now}
}

func ParseCodexRateLimits(result map[string]any, fetchedAt time.Time) protocol.RuntimeQuota {
	rl, ok := result["rateLimits"].(map[string]any)
	if !ok {
		return protocol.RuntimeQuota{Runtime: protocol.RuntimeCodex, Available: false, Groups: []protocol.QuotaGroup{}, Error: "missing rateLimits", FetchedAt: fetchedAt}
	}
	plan, _ := rl["planType"].(string)
	buckets := []protocol.QuotaBucket{}
	for _, spec := range [][2]string{{"primary", "codex-primary"}, {"secondary", "codex-secondary"}} {
		win, ok := rl[spec[0]].(map[string]any)
		if !ok {
			continue
		}
		used, _ := win["usedPercent"].(float64)
		mins, _ := win["windowDurationMins"].(float64)
		wLabel := formatWindowMins(int64(mins))
		var rt *time.Time
		if ts, ok := win["resetsAt"].(float64); ok && ts > 0 {
			t := time.Unix(int64(ts), 0).UTC()
			rt = &t
		}
		buckets = append(buckets, protocol.QuotaBucket{
			ID:                spec[1],
			Label:             fmt.Sprintf("Codex %s Remaining", wLabel),
			Window:            wLabel,
			RemainingFraction: math.Max(0, math.Min(1, (100.0-used)/100.0)),
			ResetTime:         rt,
		})
	}
	return protocol.RuntimeQuota{
		Runtime:   protocol.RuntimeCodex,
		Available: true,
		PlanLabel: plan,
		Groups:    []protocol.QuotaGroup{{Name: "Codex", Description: "Shared ChatGPT / Codex CLI quota", Buckets: buckets}},
		FetchedAt: fetchedAt,
	}
}

func formatWindowMins(mins int64) string {
	if mins <= 0 {
		return "unknown"
	}
	if mins%1440 == 0 {
		days := mins / 1440
		if days == 7 {
			return "weekly"
		}
		return fmt.Sprintf("%dd", days)
	}
	if mins%60 == 0 {
		return fmt.Sprintf("%dh", mins/60)
	}
	return fmt.Sprintf("%dm", mins)
}

func runVersion(bin string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, args...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func IsGitRepo(dir string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-C", dir, "rev-parse", "--is-inside-work-tree")
	out, err := cmd.Output()
	return err == nil && strings.TrimSpace(string(out)) == "true"
}

func CurrentBranch(dir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", dir, "rev-parse", "--abbrev-ref", "HEAD").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func ListWorkspaceFiles(root, query string, limit int) []protocol.RepoFileEntry {
	if limit <= 0 {
		limit = 60
	}
	q := strings.ToLower(strings.TrimSpace(query))
	out := make([]protocol.RepoFileEntry, 0, limit)
	skipDirs := map[string]bool{
		".git": true, "node_modules": true, "target": true, ".build": true,
		".next": true, "dist": true, "build": true, ".venv": true,
	}
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if skipDirs[name] {
				return filepath.SkipDir
			}
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if q != "" && !strings.Contains(strings.ToLower(rel), q) {
			return nil
		}
		dir := filepath.ToSlash(filepath.Dir(rel))
		if dir == "." {
			dir = ""
		}
		out = append(out, protocol.RepoFileEntry{Path: rel, Name: name, Dir: dir})
		if len(out) >= limit {
			return fs.SkipAll
		}
		return nil
	})
	return out
}
