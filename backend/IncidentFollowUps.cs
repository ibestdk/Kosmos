using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record FollowUpCreateInput(string Title, string? OwnerUsername, DateTimeOffset? DueAt);

public sealed record FollowUpPatchInput(
    string? Title,
    string? OwnerUsername,
    bool ClearOwner,
    DateTimeOffset? DueAt,
    bool ClearDueAt,
    string? Status);

public sealed record ReviewStateInput(string State, string? Comment);

internal static class IncidentFollowUps
{
    private static readonly string[] FollowUpStatuses = ["Open", "InProgress", "Completed", "Cancelled"];
    private static readonly string[] ReviewStates = ["None", "ReadyForReview", "Reviewed"];

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/v1/incidents/{id:guid}").RequireAuthorization();
        api.MapGet("/follow-ups", ListFollowUps);
        api.MapPost("/follow-ups", CreateFollowUp).RequireAuthorization("Operate");
        api.MapPatch("/follow-ups/{followUpId:guid}", UpdateFollowUp).RequireAuthorization("Operate");
        api.MapDelete("/follow-ups/{followUpId:guid}", DeleteFollowUp).RequireAuthorization("Operate");
        api.MapPost("/review-state", SetReviewState).RequireAuthorization("Operate");
    }

    private static async Task<IResult> ListFollowUps(Guid id, Store db, CancellationToken ct)
    {
        var incident = await db.Incidents.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id, ct);
        if (incident is null) return Results.NotFound();

        var items = await db.IncidentFollowUps.AsNoTracking()
            .Where(x => x.IncidentId == id)
            .OrderBy(x => x.Status == "Completed" || x.Status == "Cancelled" ? 1 : 0)
            .ThenBy(x => x.DueAt == null ? 1 : 0)
            .ThenBy(x => x.DueAt)
            .ThenByDescending(x => x.CreatedAt)
            .Take(100)
            .ToListAsync(ct);

        return Results.Ok(new
        {
            incidentId = incident.Id,
            reviewState = string.IsNullOrWhiteSpace(incident.ReviewState) ? "None" : incident.ReviewState,
            reviewRequestedAt = incident.ReviewRequestedAt,
            reviewCompletedAt = incident.ReviewCompletedAt,
            reviewedBy = incident.ReviewedBy,
            items,
        });
    }

    private static async Task<IResult> CreateFollowUp(
        Guid id,
        FollowUpCreateInput input,
        Store db,
        HttpContext http,
        UserManager<IdentityUser> users,
        CancellationToken ct)
    {
        var title = SafeData.Text(input.Title);
        if (string.IsNullOrWhiteSpace(title) || title.Length > 200)
            return Results.BadRequest(new { error = "Follow-up title is required (max 200 characters)." });

        var owner = string.IsNullOrWhiteSpace(input.OwnerUsername) ? null : input.OwnerUsername.Trim();
        if (owner is not null)
        {
            if (owner.Length > 128 || await users.FindByNameAsync(owner) is null)
                return Results.BadRequest(new { error = $"Owner username '{owner}' was not found." });
        }

        var exists = await db.Incidents.AsNoTracking().AnyAsync(x => x.Id == id, ct);
        if (!exists) return Results.NotFound();

        var now = DateTimeOffset.UtcNow;
        var item = new IncidentFollowUp
        {
            Id = Guid.CreateVersion7(),
            IncidentId = id,
            Title = title,
            OwnerUsername = owner,
            DueAt = input.DueAt?.ToUniversalTime(),
            Status = "Open",
            CreatedBy = http.User.Identity?.Name ?? "operator",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.IncidentFollowUps.Add(item);
        Operations.Record(db, http, "Incident", id, "Follow-up created",
            $"{title}{(owner is not null ? $" (owner: {owner})" : "")}{(item.DueAt is not null ? $" · due {item.DueAt:yyyy-MM-dd HH:mm} UTC" : "")}");
        await db.SaveChangesAsync(ct);

        return Results.Created($"/api/v1/incidents/{id}/follow-ups/{item.Id}", item);
    }

    private static async Task<IResult> UpdateFollowUp(
        Guid id,
        Guid followUpId,
        FollowUpPatchInput input,
        Store db,
        HttpContext http,
        UserManager<IdentityUser> users,
        CancellationToken ct)
    {
        var item = await db.IncidentFollowUps.SingleOrDefaultAsync(x => x.Id == followUpId && x.IncidentId == id, ct);
        if (item is null) return Results.NotFound();

        var changes = new List<string>();
        if (input.Title is not null)
        {
            var title = SafeData.Text(input.Title);
            if (string.IsNullOrWhiteSpace(title) || title.Length > 200)
                return Results.BadRequest(new { error = "Follow-up title must be 1–200 characters." });
            if (title != item.Title)
            {
                item.Title = title;
                changes.Add($"title={title}");
            }
        }

        if (input.ClearOwner)
        {
            if (item.OwnerUsername is not null)
            {
                item.OwnerUsername = null;
                changes.Add("owner=Unassigned");
            }
        }
        else if (input.OwnerUsername is not null)
        {
            var owner = input.OwnerUsername.Trim();
            if (owner.Length == 0)
            {
                if (item.OwnerUsername is not null)
                {
                    item.OwnerUsername = null;
                    changes.Add("owner=Unassigned");
                }
            }
            else
            {
                if (owner.Length > 128 || await users.FindByNameAsync(owner) is null)
                    return Results.BadRequest(new { error = $"Owner username '{owner}' was not found." });
                if (owner != item.OwnerUsername)
                {
                    item.OwnerUsername = owner;
                    changes.Add($"owner={owner}");
                }
            }
        }

        if (input.ClearDueAt)
        {
            if (item.DueAt is not null)
            {
                item.DueAt = null;
                changes.Add("due=Cleared");
            }
        }
        else if (input.DueAt.HasValue)
        {
            var utc = input.DueAt.Value.ToUniversalTime();
            if (utc != item.DueAt)
            {
                item.DueAt = utc;
                changes.Add($"due={utc:yyyy-MM-dd HH:mm} UTC");
            }
        }

        if (input.Status is not null)
        {
            var status = input.Status.Trim();
            if (!FollowUpStatuses.Contains(status, StringComparer.Ordinal))
                return Results.BadRequest(new { error = "Follow-up status must be Open, InProgress, Completed, or Cancelled." });
            if (status != item.Status)
            {
                var prev = item.Status;
                item.Status = status;
                item.CompletedAt = status == "Completed" ? DateTimeOffset.UtcNow : null;
                changes.Add($"{prev} → {status}");
            }
        }

        if (changes.Count > 0)
        {
            item.UpdatedAt = DateTimeOffset.UtcNow;
            Operations.Record(db, http, "Incident", id, "Follow-up updated", $"{item.Title}: {string.Join(", ", changes)}");
            await db.SaveChangesAsync(ct);
        }

        return Results.Ok(item);
    }

    private static async Task<IResult> DeleteFollowUp(Guid id, Guid followUpId, Store db, HttpContext http, CancellationToken ct)
    {
        var item = await db.IncidentFollowUps.SingleOrDefaultAsync(x => x.Id == followUpId && x.IncidentId == id, ct);
        if (item is null) return Results.NotFound();

        db.IncidentFollowUps.Remove(item);
        Operations.Record(db, http, "Incident", id, "Follow-up removed", item.Title);
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> SetReviewState(
        Guid id,
        ReviewStateInput input,
        Store db,
        HttpContext http,
        CancellationToken ct)
    {
        var nextState = (input.State ?? "").Trim();
        if (!ReviewStates.Contains(nextState, StringComparer.Ordinal))
            return Results.BadRequest(new { error = "Review state must be None, ReadyForReview, or Reviewed." });

        var comment = SafeData.Text(input.Comment);
        if (comment?.Length > 1000)
            return Results.BadRequest(new { error = "Review comment must be at most 1000 characters." });

        var incident = await db.Incidents.SingleOrDefaultAsync(x => x.Id == id, ct);
        if (incident is null) return Results.NotFound();

        var hasResolution = !string.IsNullOrWhiteSpace(incident.Resolution);
        var isClosedOrResolved = incident.Status is "Closed" or "Resolved";
        if (nextState == "ReadyForReview" && (!isClosedOrResolved || !hasResolution))
            return Results.BadRequest(new { error = "Resolve or close the incident and record resolution notes before marking it ready for review." });

        if (nextState == "Reviewed" && (!isClosedOrResolved || !hasResolution || incident.ReviewState != "ReadyForReview"))
            return Results.BadRequest(new { error = "Mark the resolved/closed incident ready for review before completing the post-incident review." });

        var prev = string.IsNullOrWhiteSpace(incident.ReviewState) ? "None" : incident.ReviewState;
        var now = DateTimeOffset.UtcNow;
        var actor = http.User.Identity?.Name ?? "operator";

        incident.ReviewState = nextState;
        if (nextState == "ReadyForReview")
        {
            incident.ReviewRequestedAt ??= now;
            incident.ReviewCompletedAt = null;
            incident.ReviewedBy = null;
        }
        else if (nextState == "Reviewed")
        {
            incident.ReviewRequestedAt ??= now;
            incident.ReviewCompletedAt = now;
            incident.ReviewedBy = actor;
        }
        else
        {
            incident.ReviewRequestedAt = null;
            incident.ReviewCompletedAt = null;
            incident.ReviewedBy = null;
        }

        var detail = string.IsNullOrWhiteSpace(comment) ? $"{prev} → {nextState}" : $"{prev} → {nextState} · {comment}";
        Operations.Record(db, http, "Incident", id, "Review state changed", detail);
        await db.SaveChangesAsync(ct);

        return Results.Ok(new
        {
            incidentId = incident.Id,
            reviewState = incident.ReviewState,
            reviewRequestedAt = incident.ReviewRequestedAt,
            reviewCompletedAt = incident.ReviewCompletedAt,
            reviewedBy = incident.ReviewedBy,
        });
    }
}
