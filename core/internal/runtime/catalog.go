package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"slices"

	"github.com/jarax/lila-code/core/internal/protocol"
)

type Skill struct {
	Name, Description, Path string
	Enabled                 bool
}
type Server struct {
	Name, AuthStatus, ToolsError string
	Tools                        []string
}
type Catalog struct {
	Skills  []Skill
	Servers []Server
}

func listSkills(ctx context.Context, rpc *JsonRpcProcess, cwd string) ([]Skill, error) {
	data, err := rpc.Request(ctx, "skills/list", map[string]any{"cwds": []string{cwd}})
	if err != nil {
		return nil, err
	}
	var reply struct{ Data []struct{ Skills []Skill } }
	if err = json.Unmarshal(data, &reply); err != nil {
		return nil, err
	}
	skills := []Skill{}
	for _, group := range reply.Data {
		for _, sk := range group.Skills {
			if sk.Enabled {
				skills = append(skills, sk)
			}
		}
	}
	return skills, nil
}
func (s *CodexSession) SkillPath(ctx context.Context, cwd, name string) (string, error) {
	skills, err := listSkills(ctx, s.rpc, cwd)
	if err != nil {
		return "", err
	}
	for _, sk := range skills {
		if sk.Name == name {
			return sk.Path, nil
		}
	}
	return "", errors.New("该技能未启用或已移除")
}

// Inspect configured tools without starting a model turn.
func Inspect(ctx context.Context, bin, cwd string) (Catalog, error) {
	var c Catalog
	cmd := exec.CommandContext(ctx, bin, "app-server", "--stdio")
	cmd.Dir = cwd
	rpc, ch, err := SpawnJsonRpc(cmd)
	if err != nil {
		return c, err
	}
	defer rpc.Terminate()
	go func() {
		for msg := range ch {
			if msg.IsServerRequest {
				_ = rpc.RespondError(msg.ID, -32601, "catalog only")
			}
		}
	}()
	if _, err = rpc.Request(ctx, "initialize", map[string]any{"clientInfo": map[string]string{"name": "lila-code", "version": protocol.Version}}); err != nil {
		return c, err
	}
	_ = rpc.Notify("initialized", nil)
	c.Skills, err = listSkills(ctx, rpc, cwd)
	if err != nil {
		return c, err
	}
	c.Servers = []Server{}
	cursor := ""
	for {
		params := map[string]any{"detail": "toolsAndAuthOnly"}
		if cursor != "" {
			params["cursor"] = cursor
		}
		data, err := rpc.Request(ctx, "mcpServerStatus/list", params)
		if err != nil {
			return c, err
		}
		var reply struct {
			Data []struct {
				Name, AuthStatus, ToolsError string
				Tools                        map[string]json.RawMessage
			}
			NextCursor string
		}
		if err = json.Unmarshal(data, &reply); err != nil {
			return c, err
		}
		for _, d := range reply.Data {
			names := []string{}
			for k := range d.Tools {
				names = append(names, k)
			}
			slices.Sort(names)
			c.Servers = append(c.Servers, Server{d.Name, d.AuthStatus, d.ToolsError, names})
		}
		if reply.NextCursor == "" || cursor == reply.NextCursor {
			break
		}
		cursor = reply.NextCursor
	}
	return c, nil
}
