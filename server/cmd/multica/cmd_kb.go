package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
)

var kbCmd = &cobra.Command{
	Use:     "kb",
	Aliases: []string{"knowledge"},
	Short:   "Search and read the cross-workspace personal knowledge base",
	Long: `Search and read notes from the current user's account-level personal knowledge base.

Works across workspaces and is read-only for agent runtimes (returning only active,
confirmed notes owned by the requesting user).`,
}

var kbSearchCmd = &cobra.Command{
	Use:   "search [query]",
	Short: "Search personal knowledge notes by keyword, tag, or folder",
	Args:  cobra.MaximumNArgs(1),
	RunE:  runKBSearch,
}

var kbListCmd = &cobra.Command{
	Use:   "list",
	Short: "List active personal knowledge notes",
	Args:  cobra.NoArgs,
	RunE:  runKBList,
}

var kbGetCmd = &cobra.Command{
	Use:   "get <id>",
	Short: "Read the full Markdown content of a personal knowledge note",
	Args:  cobra.ExactArgs(1),
	RunE:  runKBGet,
}

func init() {
	for _, c := range []*cobra.Command{kbSearchCmd, kbListCmd} {
		c.Flags().String("tag", "", "Filter notes by tag")
		c.Flags().String("folder", "", "Filter notes by folder ID (or 'unfiled')")
		c.Flags().String("kind", "", "Filter notes by kind: note, card, or memory")
		c.Flags().Int("limit", 20, "Maximum number of notes to return")
		c.Flags().String("output", "json", "Output format: json or table")
	}
	kbGetCmd.Flags().String("output", "markdown", "Output format: markdown or json")

	kbCmd.AddCommand(kbSearchCmd)
	kbCmd.AddCommand(kbListCmd)
	kbCmd.AddCommand(kbGetCmd)
}

type kbDocumentItem struct {
	ID        string   `json:"id"`
	FolderID  *string  `json:"folder_id"`
	Kind      string   `json:"kind"`
	Title     string   `json:"title"`
	Summary   string   `json:"summary"`
	Content   string   `json:"content"`
	Tags      []string `json:"tags"`
	Status    string   `json:"status"`
	UpdatedAt string   `json:"updated_at"`
}

func runKBSearch(cmd *cobra.Command, args []string) error {
	query := ""
	if len(args) > 0 {
		query = strings.TrimSpace(args[0])
	}
	return fetchAndRenderKBList(cmd, query)
}

func runKBList(cmd *cobra.Command, _ []string) error {
	return fetchAndRenderKBList(cmd, "")
}

func fetchAndRenderKBList(cmd *cobra.Command, query string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	tag, _ := cmd.Flags().GetString("tag")
	folder, _ := cmd.Flags().GetString("folder")
	kind, _ := cmd.Flags().GetString("kind")
	limit, _ := cmd.Flags().GetInt("limit")
	output, _ := cmd.Flags().GetString("output")

	q := url.Values{}
	q.Set("status", "active")
	q.Set("include_content", "false")
	if query != "" {
		q.Set("q", query)
	}
	if strings.TrimSpace(tag) != "" {
		q.Set("tag", strings.TrimSpace(tag))
	}
	if strings.TrimSpace(folder) != "" {
		q.Set("folder_id", strings.TrimSpace(folder))
	}
	if strings.TrimSpace(kind) != "" {
		q.Set("kind", strings.TrimSpace(kind))
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}

	var resp struct {
		Documents []kbDocumentItem `json:"documents"`
	}
	if err := client.GetJSON(ctx, "/api/me/knowledge/documents?"+q.Encode(), &resp); err != nil {
		return fmt.Errorf("search knowledge base: %w", err)
	}

	if output != "table" {
		// Return compact catalog items (title, summary, kind, tags, id) so search
		// output stays light for agent context windows.
		compact := make([]map[string]any, 0, len(resp.Documents))
		for _, doc := range resp.Documents {
			docKind := doc.Kind
			if docKind == "" {
				docKind = "note"
			}
			compact = append(compact, map[string]any{
				"id":         doc.ID,
				"folder_id":  doc.FolderID,
				"kind":       docKind,
				"title":      doc.Title,
				"summary":    doc.Summary,
				"tags":       doc.Tags,
				"updated_at": doc.UpdatedAt,
			})
		}
		return cli.PrintJSON(os.Stdout, map[string]any{"documents": compact})
	}

	headers := []string{"ID", "TITLE", "TAGS", "UPDATED"}
	rows := make([][]string, 0, len(resp.Documents))
	for _, doc := range resp.Documents {
		rows = append(rows, []string{
			doc.ID,
			doc.Title,
			strings.Join(doc.Tags, ", "),
			doc.UpdatedAt,
		})
	}
	cli.PrintTable(os.Stdout, headers, rows)
	return nil
}

func runKBGet(cmd *cobra.Command, args []string) error {
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	id := strings.TrimSpace(args[0])
	var doc kbDocumentItem
	if err := client.GetJSON(ctx, "/api/me/knowledge/documents/"+url.PathEscape(id), &doc); err != nil {
		return fmt.Errorf("get knowledge note: %w", err)
	}

	output, _ := cmd.Flags().GetString("output")
	if output == "json" {
		return cli.PrintJSON(os.Stdout, doc)
	}

	fmt.Fprintf(os.Stdout, "# %s\n", doc.Title)
	if len(doc.Tags) > 0 {
		fmt.Fprintf(os.Stdout, "Tags: %s\n", strings.Join(doc.Tags, ", "))
	}
	if doc.Summary != "" {
		fmt.Fprintf(os.Stdout, "\n> %s\n", doc.Summary)
	}
	if doc.Content != "" {
		fmt.Fprintf(os.Stdout, "\n%s\n", strings.TrimRight(doc.Content, "\n"))
	}
	return nil
}
