SELECT CASE WHEN count(*)=1 AND min(json_extract(a.info,'$.info.kind')) IN ('episodedetails','movie')
            THEN min(json_extract(a.info,'$.info.title')) END
FROM nas_sidecar_links j JOIN nas_sidecar_files a ON a.id=j.sidecar
WHERE j.file=f.id AND a.format='NFO' AND lower(a.name) NOT IN ('tvshow.nfo','season.nfo','movie.nfo')
